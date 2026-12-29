import type { ReactNode } from 'react';

/**
 * Where NetroBot puts what it has to ask or tell. In a chat that is after the last message, in line
 * with what the agent wrote, and on any other screen down the page. Whatever shows a `Box` puts it
 * in here, so that all of them sit in the same place.
 */
export const Boxes = ({ children }: { children: ReactNode }) => (
  <div className="boxes">{children}</div>
);

interface Props {
  /** A few words above the title, such as who asks. */
  lead?: ReactNode;
  title?: ReactNode;
  /** What it is about, each part under its own name. */
  parts?: { label: string; text: ReactNode }[];
  /** What to fill in, above the buttons. */
  fields?: ReactNode;
  /** The buttons, the main one first. */
  actions?: ReactNode;
  /** Anything else, under the buttons. */
  children?: ReactNode;
  problem?: string | undefined;
}

/** One question or message from NetroBot itself, with its buttons. */
export const Box = ({ lead, title, parts = [], fields, children, actions, problem }: Props) => (
  <div className="box" role="group">
    {lead && <p className="lead">{lead}</p>}
    {title && <h3>{title}</h3>}
    {parts.length > 0 && (
      <dl>
        {parts.map(({ label, text }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    )}
    {fields && <div className="fields">{fields}</div>}
    {actions && <div className="actions">{actions}</div>}
    {children}
    {problem && (
      <p className="notice" role="alert">
        {problem}
      </p>
    )}
  </div>
);
