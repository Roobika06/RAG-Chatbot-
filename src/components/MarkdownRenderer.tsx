import React from 'react';
import type { RetrievedChunk } from '../types/rag';

interface MarkdownRendererProps {
  content: string;
  sources?: RetrievedChunk[];
  activeCitation?: number | null;
  onCitationClick?: (citationIndex: number) => void;
}

function renderInlineNodes(
  text: string,
  sources: RetrievedChunk[] | undefined,
  activeCitation: number | null | undefined,
  onCitationClick?: (citationIndex: number) => void,
  keyPrefix = ''
): React.ReactNode[] {
  // Tokenize **bold**, `code`, *italic*, and [1] citations safely without raw HTML
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[\d+\])/g;
  const parts = text.split(pattern);
  const nodes: React.ReactNode[] = [];

  parts.forEach((part, idx) => {
    if (!part) return;
    const key = `${keyPrefix}_${idx}`;

    const citationMatch = part.match(/^\[(\d+)\]$/);
    if (citationMatch && onCitationClick) {
      const num = Number(citationMatch[1]);
      const matchedSource = sources?.find((s) => s.citationIndex === num);
      if (matchedSource) {
        const isActive = activeCitation === num;
        nodes.push(
          <button
            key={key}
            type="button"
            onClick={() => onCitationClick(num)}
            title={`${matchedSource.chunk.documentName} · ${matchedSource.chunk.section} (Page ${matchedSource.chunk.pageNumber})`}
            className={`inline-flex items-center justify-center align-baseline mx-0.5 px-1.5 py-0.5 text-[11px] leading-none font-mono font-semibold rounded transition-colors cursor-pointer tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2563EB] ${
              isActive
                ? 'bg-[#2563EB] text-white'
                : 'bg-[#2563EB]/10 text-[#1D4ED8] hover:bg-[#2563EB]/20 dark:bg-[#3B82F6]/20 dark:text-[#93C5FD] dark:hover:bg-[#3B82F6]/30'
            }`}
          >
            {num}
          </button>
        );
        return;
      }
    }

    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      nodes.push(
        <strong key={key} className="font-semibold text-slate-900 dark:text-slate-50">
          {renderInlineNodes(part.slice(2, -2), sources, activeCitation, onCitationClick, `${key}_b`)}
        </strong>
      );
      return;
    }

    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 text-[13px] font-mono rounded bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200"
        >
          {part.slice(1, -1)}
        </code>
      );
      return;
    }

    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      nodes.push(
        <em key={key} className="italic">
          {part.slice(1, -1)}
        </em>
      );
      return;
    }

    nodes.push(<React.Fragment key={key}>{part}</React.Fragment>);
  });

  return nodes;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  sources,
  activeCitation,
  onCitationClick,
}) => {
  const blocks: React.ReactNode[] = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');

  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      blocks.push(
        <pre
          key={`code_${blockKey++}`}
          className="my-3 p-3.5 rounded-lg bg-slate-900 text-slate-100 dark:bg-slate-950 border border-slate-800 overflow-x-auto text-[13px] font-mono leading-relaxed"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls =
        level === 1
          ? 'text-base font-semibold text-slate-900 dark:text-slate-50 mt-4 mb-1.5'
          : 'text-[15px] font-semibold text-slate-900 dark:text-slate-100 mt-3.5 mb-1';
      blocks.push(
        <h4 key={`h_${blockKey++}`} className={cls}>
          {renderInlineNodes(text, sources, activeCitation, onCitationClick, `h_${blockKey}`)}
        </h4>
      );
      i++;
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul
          key={`ul_${blockKey++}`}
          className="my-2.5 space-y-1.5 pl-5 list-disc marker:text-slate-400 dark:marker:text-slate-500"
        >
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineNodes(item, sources, activeCitation, onCitationClick, `ul_${blockKey}_${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol
          key={`ol_${blockKey++}`}
          className="my-2.5 space-y-1.5 pl-5 list-decimal marker:text-slate-400 dark:marker:text-slate-500"
        >
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineNodes(item, sources, activeCitation, onCitationClick, `ol_${blockKey}_${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Standard paragraph
    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,3}\s+/.test(lines[i].trim()) &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }

    blocks.push(
      <p key={`p_${blockKey++}`} className="my-2 first:mt-0 last:mb-0 leading-relaxed">
        {renderInlineNodes(paraLines.join(' '), sources, activeCitation, onCitationClick, `p_${blockKey}`)}
      </p>
    );
  }

  return <div className="text-[15px] text-slate-700 dark:text-slate-300">{blocks}</div>;
};
