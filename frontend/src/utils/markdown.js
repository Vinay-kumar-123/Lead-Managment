import React from 'react';
import { Link } from 'react-router-dom';

function sanitizeLinkHref(rawHref) {
  const trimmed = String(rawHref || '').trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  // Allow only strict single-leading-slash internal paths (block // and /\)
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

function renderAnchorNode(href, labelChildren, key) {
  const safe = sanitizeLinkHref(href);
  if (safe?.type === 'internal') {
    return React.createElement(
      Link,
      {
        key,
        to: safe.href,
        className: 'text-accent font-medium hover:underline',
      },
      ...(Array.isArray(labelChildren) ? labelChildren : [labelChildren])
    );
  }
  if (safe?.type === 'external') {
    return React.createElement(
      'a',
      {
        key,
        href: safe.href,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'text-accent font-medium hover:underline',
      },
      ...(Array.isArray(labelChildren) ? labelChildren : [labelChildren])
    );
  }
  return Array.isArray(labelChildren)
    ? React.createElement(React.Fragment, { key }, ...labelChildren)
    : labelChildren;
}

function renderLinkLabelNodes(rawLabel, keyPrefix) {
  const input = String(rawLabel || '');
  const boldRegex = /\*\*([^*]+)\*\*/g;
  const nodes = [];
  let lastIndex = 0;
  let idx = 0;
  let match;
  while ((match = boldRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(input.slice(lastIndex, match.index));
    }
    nodes.push(
      React.createElement(
        'strong',
        { key: `${keyPrefix}-lb-${idx++}`, className: 'font-semibold text-primary' },
        match[1]
      )
    );
    lastIndex = boldRegex.lastIndex;
  }
  if (lastIndex < input.length) {
    nodes.push(input.slice(lastIndex));
  }
  return nodes.length > 0 ? nodes : [input];
}

function renderBoldInnerNodes(rawBold, keyPrefix) {
  const input = String(rawBold || '');
  const linkRegex = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  const nodes = [];
  let lastIndex = 0;
  let idx = 0;
  let match;
  while ((match = linkRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(input.slice(lastIndex, match.index));
    }
    nodes.push(renderAnchorNode(match[2], match[1], `${keyPrefix}-bl-${idx++}`));
    lastIndex = linkRegex.lastIndex;
  }
  if (lastIndex < input.length) {
    nodes.push(input.slice(lastIndex));
  }
  return nodes.length > 0 ? nodes : [input];
}

function renderInlineMarkdown(text, keyPrefix = 'inline') {
  const input = String(text || '');
  const tokenRegex = /(\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
  const nodes = [];
  let lastIndex = 0;
  let tokenIdx = 0;
  let match;

  while ((match = tokenRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(input.slice(lastIndex, match.index));
    }
    const key = `${keyPrefix}-${tokenIdx++}`;
    if (match[2] !== undefined && match[3] !== undefined) {
      nodes.push(renderAnchorNode(match[3], renderLinkLabelNodes(match[2], key), key));
    } else if (match[4] !== undefined) {
      nodes.push(
        React.createElement(
          'strong',
          { key, className: 'font-semibold text-primary' },
          ...renderBoldInnerNodes(match[4], key)
        )
      );
    } else if (match[5] !== undefined) {
      nodes.push(React.createElement('em', { key, className: 'italic' }, match[5]));
    } else if (match[6] !== undefined) {
      nodes.push(
        React.createElement(
          'code',
          {
            key,
            className: 'px-1.5 py-0.5 rounded bg-surface-muted text-primary text-xs font-mono',
          },
          match[6]
        )
      );
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < input.length) {
    nodes.push(input.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : [input];
}

export function renderMarkdownContent(rawMarkdown) {
  const normalized = String(rawMarkdown || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return null;

  const lines = normalized.split('\n');
  const elements = [];
  let blockKey = 0;
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      elements.push(
        React.createElement('hr', {
          key: `hr-${blockKey++}`,
          className: 'my-6 border-border-subtle',
        })
      );
      i++;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      // Demote # inside article bodies to h2 so page keeps exactly one <h1>
      const tag = level <= 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
      const className =
        tag === 'h2'
          ? 'text-xl sm:text-2xl font-bold text-primary mt-8 mb-3 leading-snug'
          : tag === 'h3'
            ? 'text-lg sm:text-xl font-semibold text-primary mt-6 mb-2.5 leading-snug'
            : 'text-base font-semibold text-primary mt-5 mb-2';
      elements.push(
        React.createElement(
          tag,
          { key: `${tag}-${blockKey++}`, className },
          ...renderInlineMarkdown(headingMatch[2], `h-${blockKey}`)
        )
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
      elements.push(
        React.createElement(
          'blockquote',
          {
            key: `quote-${blockKey++}`,
            className: 'my-5 pl-4 border-l-4 border-accent/60 text-text-secondary italic',
          },
          ...renderInlineMarkdown(quoteLines.join(' '), `q-${blockKey}`)
        )
      );
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      elements.push(
        React.createElement(
          'ul',
          {
            key: `ul-${blockKey++}`,
            className: 'my-4 pl-6 list-disc space-y-2 text-text-secondary leading-relaxed',
          },
          ...items.map((itemText, idx) =>
            React.createElement(
              'li',
              { key: `li-${blockKey}-${idx}` },
              ...renderInlineMarkdown(itemText, `uli-${blockKey}-${idx}`)
            )
          )
        )
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      elements.push(
        React.createElement(
          'ol',
          {
            key: `ol-${blockKey++}`,
            className: 'my-4 pl-6 list-decimal space-y-2 text-text-secondary leading-relaxed',
          },
          ...items.map((itemText, idx) =>
            React.createElement(
              'li',
              { key: `oli-${blockKey}-${idx}` },
              ...renderInlineMarkdown(itemText, `oli-${blockKey}-${idx}`)
            )
          )
        )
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
      elements.push(
        React.createElement(
          'p',
          {
            key: `p-${blockKey++}`,
            className: 'text-text-secondary leading-relaxed mb-4',
          },
          ...renderInlineMarkdown(paraLines.join(' '), `p-${blockKey}`)
        )
      );
    }
  }

  return elements;
}
