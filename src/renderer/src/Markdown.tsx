import type { ReactNode } from 'react'

/** Inline markdown: bold text and inline code. Agent text is rendered as React nodes, never HTML. */
function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  let index = 0
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]
    if (token.startsWith('**')) {
      nodes.push(<strong key={`${keyPrefix}-b${index}`}>{token.slice(2, -2)}</strong>)
    } else {
      nodes.push(
        <code className="md-inline-code" key={`${keyPrefix}-c${index}`}>
          {token.slice(1, -1)}
        </code>
      )
    }
    last = match.index + token.length
    index += 1
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

const SPECIAL = /^(#{1,4}\s|```|>\s?|\s*[-*+]\s+|\s*\d+[.)]\s+|---+\s*$)/

function isSpecial(line: string): boolean {
  return SPECIAL.test(line)
}

/** A small markdown renderer that stays readable while an answer is still streaming. */
export function Markdown({ text }: { text: string }): ReactNode {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let key = 0

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i += 1
      continue
    }

    if (line.trimStart().startsWith('```')) {
      const language = line.trim().slice(3).trim()
      const code: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        code.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(
        <div className="md-code-wrap" key={`code-${key++}`}>
          {language ? <div className="md-code-lang">{language}</div> : null}
          <pre className="md-code">
            <code>{code.join('\n')}</code>
          </pre>
        </div>
      )
      continue
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) {
      const level = heading[1].length
      const content = inline(heading[2], `h-${key}`)
      if (level === 1) blocks.push(<h2 key={`h-${key++}`}>{content}</h2>)
      else if (level === 2) blocks.push(<h3 key={`h-${key++}`}>{content}</h3>)
      else blocks.push(<h4 key={`h-${key++}`}>{content}</h4>)
      i += 1
      continue
    }

    if (/^---+\s*$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${key++}`} />)
      i += 1
      continue
    }

    if (/^>\s?/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push(
        <blockquote key={`q-${key++}`}>
          {quote.map((part, qi) => (
            <p key={qi}>{inline(part, `q-${key}-${qi}`)}</p>
          ))}
        </blockquote>
      )
      continue
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ul key={`ul-${key++}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{inline(item, `li-${key}-${itemIndex}`)}</li>
          ))}
        </ul>
      )
      continue
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ol key={`ol-${key++}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{inline(item, `oli-${key}-${itemIndex}`)}</li>
          ))}
        </ol>
      )
      continue
    }

    const paragraph: string[] = [line]
    i += 1
    while (i < lines.length && lines[i].trim() && !isSpecial(lines[i])) {
      paragraph.push(lines[i])
      i += 1
    }
    blocks.push(
      <p key={`p-${key++}`}>{inline(paragraph.join('\n'), `p-${key}`)}</p>
    )
  }

  return <div className="markdown">{blocks}</div>
}
