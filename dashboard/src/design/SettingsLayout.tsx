import type { ReactNode } from 'react';

/** A titled group of settings rows on one surface. */
export function SettingsSection({
  title,
  description,
  children,
  id,
}: {
  title?: string;
  description?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className="settings-section" id={id} aria-label={title}>
      {title ? (
        <header className="settings-section-head">
          <h3 className="settings-section-title">{title}</h3>
          {description ? <p className="settings-section-desc">{description}</p> : null}
        </header>
      ) : null}
      <div className="settings-card">{children}</div>
    </section>
  );
}

/** One setting: title and short description on the left, the control on the right. */
export function SettingsRow({
  title,
  description,
  control,
  error,
  htmlFor,
  stacked = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  error?: string;
  htmlFor?: string;
  /** Put the control under the text (long inputs such as a folder path). */
  stacked?: boolean;
}) {
  const Title = htmlFor ? 'label' : 'div';
  return (
    <div className={`settings-row${stacked ? ' is-stacked' : ''}${error ? ' has-error' : ''}`}>
      <div className="settings-row-text">
        <Title className="settings-row-title" {...(htmlFor ? { htmlFor } : {})}>
          {title}
        </Title>
        {description ? <div className="settings-row-desc">{description}</div> : null}
        {error ? (
          <div className="settings-row-error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
      <div className="settings-row-control">{control}</div>
    </div>
  );
}
