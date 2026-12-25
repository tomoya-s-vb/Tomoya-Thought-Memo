// Supabase Edge Function: claude-proxy
// Deploy via Supabase Dashboard → Edge Functions → "Deploy a new function" → "Via Editor"
// Function name: claude-proxy
// After deploying, set the secret: Project Settings → Edge Functions → Secrets
//   ANTHROPIC_API_KEY = sk-ant-...

import { createClient } from 'npm:@supabase/supabase-js@2'

const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY')!
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const MODEL = 'claude-sonnet-5'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, 'content-type': 'application/json' },
  })
}

function buildOrganizePrompt(text: string, targetChars: number | null) {
  const lengthInstruction = targetChars
    ? `\n文字数の目安: 日本語で約${targetChars}字程度に収めてください(多少前後しても構いません)。`
    : ''
  return `以下はメモ書きの日本語の文章です。誤字脱字を直し、読みやすく段落や文章構成を整理してください。元の意味・トーン・言葉選びはできるだけ保ってください。出力は整理後の文章のみとし、前置きや説明、見出しは一切付けないでください。${lengthInstruction}\n\n---\n${text}\n---`
}

function buildSynthesizePrompt(notesArr: { title: string; content: string }[], styleGuide: string) {
  const notesText = notesArr.map((n, i) => `【メモ${i + 1}】${n.title}\n${n.content}`).join('\n\n')
  return `あなたはnote.comに記事を書くライターです。以下の文体ガイドを参考にしながら、下にある複数のメモを1本のまとまった記事として書き起こしてください。単なる要約ではなく、読み物としてのnote記事にしてください。\n\n# 文体ガイド\n${styleGuide || '(特に指定なし。自然な日本語のエッセイ調で。)'}\n\n# 元になるメモ\n${notesText}\n\n# 出力形式\n1行目に「タイトル: 」に続けて記事タイトルを書き、1行空けてから本文を書いてください。前置きや説明は不要です。`
}

function buildAskPrompt(question: string, notesArr: { title: string; content: string }[]) {
  const notesText = notesArr.map((n, i) => `[${i + 1}] ${n.title}\n${n.content}`).join('\n\n')
  return `以下は複数のメモです。この中の情報だけを根拠に、質問に日本語で答えてください。メモにない情報は推測せず、分からなければ「メモの中には見つかりませんでした」と答えてください。\n\n# メモ一覧\n${notesText}\n\n# 質問\n${question}\n\n# 出力形式(JSONのみ。前後に説明文やコードブロックの記号を付けない)\n{"answer": "回答本文", "referenced": [参照したメモの番号を配列で]}`
}

async function callClaudeOnce(messages: { role: string; content: string }[], maxTokens: number) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      messages,
    }),
  })
  if (!res.ok) {
    const detail = await res.text()
    throw new Error(`claude_api_error: ${res.status} ${detail}`)
  }
  const data = await res.json()
  const text = (data.content || []).map((b: any) => b.text || '').join('')
  return { text, stopReason: data.stop_reason as string }
}

// Whatever max_tokens we pick, a long enough source or a high enough target
// length can still hit the ceiling mid-sentence. Rather than guess a bigger
// number, detect stop_reason "max_tokens" and ask the model to continue
// exactly where it left off, concatenating the pieces — this guarantees a
// finished sentence instead of a 尻切れトンボ, whatever the length turns out to be.
async function callClaude(prompt: string, maxTokens: number, maxContinuations = 3) {
  const messages: { role: string; content: string }[] = [{ role: 'user', content: prompt }]
  let fullText = ''
  for (let i = 0; i <= maxContinuations; i++) {
    const { text, stopReason } = await callClaudeOnce(messages, maxTokens)
    fullText += text
    if (stopReason !== 'max_tokens') break
    messages.push({ role: 'assistant', content: fullText })
    messages.push({ role: 'user', content: '続きを、直前の文章に自然につながる形でそのまま出力してください。前置きや繰り返し、確認の言葉は一切不要です。' })
  }
  return fullText
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    // Only signed-in users of this app may spend the API key's budget.
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'unauthorized' }, 401)
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) return json({ error: 'unauthorized' }, 401)

    const body = await req.json()

    if (body.task === 'organize') {
      const targetChars = Number.isFinite(body.targetChars) ? Math.max(50, Math.min(20000, body.targetChars)) : null
      // Long Japanese output needs a generous ceiling or it gets cut off mid-sentence.
      // When the user gives a target length we can scale to it instead of maxing out.
      const maxTokens = targetChars ? Math.min(8192, Math.ceil(targetChars * 2) + 200) : 8192
      const text = await callClaude(buildOrganizePrompt(body.text || '', targetChars), maxTokens)
      return json({ result: text })
    }

    if (body.task === 'synthesize') {
      const raw = await callClaude(buildSynthesizePrompt(body.notes || [], body.styleGuide || ''), 3000)
      const m = raw.match(/^タイトル[:：]\s*(.+?)\n+([\s\S]*)$/)
      const title = m ? m[1].trim() : ''
      const content = m ? m[2].trim() : raw.trim()
      return json({ title, content })
    }

    if (body.task === 'ask') {
      const raw = await callClaude(buildAskPrompt(body.question || '', body.notes || []), 1500)
      let parsed
      try {
        const cleaned = raw.replace(/^```(json)?/i, '').replace(/```$/, '').trim()
        parsed = JSON.parse(cleaned)
      } catch {
        parsed = { answer: raw.trim(), referenced: [] }
      }
      return json(parsed)
    }

    return json({ error: 'unknown_task' }, 400)
  } catch (e) {
    return json({ error: String(e) }, 500)
  }
})
