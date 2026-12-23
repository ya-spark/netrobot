import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * What an agent wrote, with its lists, tables and code laid out. HTML in it stays plain text, and
 * pictures are left out, because loading one could tell a website what was said.
 */
export const Reply = ({ text }: { text: string }) => (
  <div className="reply">
    <Markdown
      remarkPlugins={[remarkGfm]}
      disallowedElements={['img']}
      components={{
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        ),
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
);
