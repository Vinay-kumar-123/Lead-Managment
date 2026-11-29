export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Safely serializes JSON for inclusion inside `<script type="application/json">`
 * or `<script type="application/ld+json">` without closing tag or Unicode line-break hazards.
 */
export function safeJsonForHtmlScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeMarkdownHref(rawHref) {
  const trimmed = String(rawHref || '').trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  // Allow only strict single-leading-slash internal routes (block // and /\)
  if (trimmed.startsWith('/')) {
    if (/^\/[/\\]/.test(trimmed) || /\\/.test(trimmed)) {
      return null;
    }
    return { type: 'internal', href: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { type: 'external', href: parsed.toString() };
    }
  } catch {
    return null;
  }
  return null;
}

function renderAnchorHtml(href, labelHtml) {
  const safe = sanitizeMarkdownHref(href);
  if (safe?.type === 'internal') {
    return `<a href="${escapeHtml(safe.href)}" class="text-accent font-medium hover:underline">${labelHtml}</a>`;
  }
  if (safe?.type === 'external') {
    return `<a href="${escapeHtml(safe.href)}" target="_blank" rel="noopener noreferrer" class="text-accent font-medium hover:underline">${labelHtml}</a>`;
  }
  return labelHtml;
}

function renderLinkLabelHtml(rawLabel) {
  const input = String(rawLabel || '');
  const boldRegex = /\*\*([^*]+)\*\*/g;
  let out = '';
  let lastIndex = 0;
  let match;
  while ((match = boldRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(input.slice(lastIndex, match.index));
    }
    out += `<strong class="font-semibold text-primary">${escapeHtml(match[1])}</strong>`;
    lastIndex = boldRegex.lastIndex;
  }
  if (lastIndex < input.length) {
    out += escapeHtml(input.slice(lastIndex));
  }
  return out;
}

function renderBoldInnerHtml(rawBold) {
  const input = String(rawBold || '');
  const linkRegex = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let out = '';
  let lastIndex = 0;
  let match;
  while ((match = linkRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(input.slice(lastIndex, match.index));
    }
    out += renderAnchorHtml(match[2], escapeHtml(match[1]));
    lastIndex = linkRegex.lastIndex;
  }
  if (lastIndex < input.length) {
    out += escapeHtml(input.slice(lastIndex));
  }
  return out;
}

function renderInlineMarkdownToHtml(rawText) {
  const input = String(rawText || '');
  const tokenRegex = /(\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
  let out = '';
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(input.slice(lastIndex, match.index));
    }

    if (match[2] !== undefined && match[3] !== undefined) {
      out += renderAnchorHtml(match[3], renderLinkLabelHtml(match[2]));
    } else if (match[4] !== undefined) {
      out += `<strong class="font-semibold text-primary">${renderBoldInnerHtml(match[4])}</strong>`;
    } else if (match[5] !== undefined) {
      out += `<em class="italic">${escapeHtml(match[5])}</em>`;
    } else if (match[6] !== undefined) {
      out += `<code class="px-1.5 py-0.5 rounded bg-surface-muted text-primary text-xs font-mono">${escapeHtml(match[6])}</code>`;
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < input.length) {
    out += escapeHtml(input.slice(lastIndex));
  }

  return out;
}

export function renderMarkdownToHtml(rawMarkdown) {
  const normalized = String(rawMarkdown || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return '';

  const lines = normalized.split('\n');
  const htmlBlocks = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      htmlBlocks.push('<hr class="my-6 border-border-subtle" />');
      i++;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const tag = level <= 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
      const className =
        tag === 'h2'
          ? 'text-xl sm:text-2xl font-bold text-primary mt-8 mb-3 leading-snug'
          : tag === 'h3'
            ? 'text-lg sm:text-xl font-semibold text-primary mt-6 mb-2.5 leading-snug'
            : 'text-base font-semibold text-primary mt-5 mb-2';
      htmlBlocks.push(
        `<${tag} class="${className}">${renderInlineMarkdownToHtml(headingMatch[2])}</${tag}>`
      );
      i++;
      continue;
    }

    if (trimmed.startsWith('> ')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().slice(2));
        i++;
      }
      htmlBlocks.push(
        `<blockquote class="my-5 pl-4 border-l-4 border-accent/60 text-text-secondary italic">${renderInlineMarkdownToHtml(quoteLines.join(' '))}</blockquote>`
      );
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      const listHtml = items
        .map((item) => `<li>${renderInlineMarkdownToHtml(item)}</li>`)
        .join('');
      htmlBlocks.push(
        `<ul class="my-4 pl-6 list-disc space-y-2 text-text-secondary leading-relaxed">${listHtml}</ul>`
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      const listHtml = items
        .map((item) => `<li>${renderInlineMarkdownToHtml(item)}</li>`)
        .join('');
      htmlBlocks.push(
        `<ol class="my-4 pl-6 list-decimal space-y-2 text-text-secondary leading-relaxed">${listHtml}</ol>`
      );
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^([-*_])\1{2,}$/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('> ')
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }

    if (paraLines.length > 0) {
      htmlBlocks.push(
        `<p class="text-text-secondary leading-relaxed mb-4">${renderInlineMarkdownToHtml(paraLines.join(' '))}</p>`
      );
    }
  }

  return htmlBlocks.join('\n');
}
