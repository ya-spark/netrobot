import { type ComponentProps, memo, useRef } from 'react';
import Markdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import { Icon } from './Icon.js';
import { words } from './words.js';
import { Copy } from './Copy.js';

/** A piece of code, under a line with its language and a button to copy it. */
function Code({ node, children, ...rest }: ComponentProps<'pre'> & { node?: unknown }) {
  const box = useRef<HTMLPreElement>(null);
  const [code] = (node as { children?: { properties?: { className?: unknown } }[] }).children ?? [];
  const names = code?.properties?.className;
  const language = (Array.isArray(names) ? names : [])
    .map(String)
    .find((name) => name.startsWith('language-'))
    ?.slice('language-'.length);
  return (
    <div className="code-block">
      <div className="top">
        <span>{language}</span>
        <Copy text={() => box.current?.textContent ?? ''} />
      </div>
      <pre ref={box} {...rest}>
        {children}
      </pre>
    </div>
  );
}

/**
 * What an agent wrote, with its lists, tables and code laid out. HTML in it stays plain text, and
 * pictures are left out, because loading one could tell a website what was said.
 */
export const Reply = memo(({ text }: { text: string }) => (
  <div className="reply">
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      disallowedElements={['img']}
      components={{
        a: ({ href, children }) =>
          href?.startsWith('#/artefacts/') ? (
            <a className="button file-card" href={href}>
              <Icon name="document" />
              <span>
                <b>{children}</b>
                <span className="quiet">{words.openArtefact}</span>
              </span>
            </a>
          ) : (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
        pre: Code,
        table: ({ children }) => (
          <div className="scroll">
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {text}
    </Markdown>
  </div>
));
