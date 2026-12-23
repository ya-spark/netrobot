import type { ReactNode } from 'react';

interface Props {
  title: ReactNode;
  /** One line that says enough to not have to open it. */
  about?: ReactNode;
  /** Whether it starts open. The person can still close it. */
  open?: boolean | undefined;
  marked?: boolean | undefined;
  children: ReactNode;
}

/** A card that shows its name, and opens to show the rest. */
export const Fold = ({ title, about, open = false, marked = false, children }: Props) => (
  <details className={marked ? 'card fold marked' : 'card fold'} open={open}>
    <summary>
      <span className="title">{title}</span>
      {about && <span className="quiet">{about}</span>}
    </summary>
    <div className="inside">{children}</div>
  </details>
);
