import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { Check, CircleCheck, CircleX, Copy, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react';

export const cx = (...names) => names.filter(Boolean).join(' ');

const BUTTON = {
  primary: 'bg-brand text-white hover:bg-brand-dark',
  secondary: 'border border-line bg-white text-ink hover:border-brand hover:text-brand',
  danger: 'bg-bad text-white hover:brightness-90',
  ghost: 'text-muted hover:bg-canvas hover:text-ink',
};
export function Button({ variant = 'primary', icon: Icon, busy, small, children, className, ...props }) {
  return (
    <button type="button" {...props} disabled={props.disabled || busy}
      className={cx('inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition active:scale-[.97] disabled:opacity-50',
        small ? 'min-h-8 px-3 py-1 text-sm' : 'min-h-10 px-4 py-2', BUTTON[variant], className)}>
      {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : Icon && <Icon size={16} aria-hidden />}
      {children}
    </button>
  );
}
export function IconButton({ icon: Icon, label, className, ...props }) {
  return (
    <button type="button" aria-label={label} title={label} {...props}
      className={cx('grid size-9 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-canvas hover:text-ink disabled:opacity-40', className)}>
      <Icon size={17} aria-hidden />
    </button>
  );
}

export function Page({ title, intro, actions, children }) {
  useEffect(() => { document.title = `${title} · HostDeck`; }, [title]);
  return (
    <div className="page-in mx-auto w-full max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold break-words">{title}</h1>
          {intro && <p className="mt-1 max-w-2xl text-muted">{intro}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}
export function Card({ title, actions, children, className, flush }) {
  return (
    <section className={cx('card', className)}>
      {title && (
        <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 px-5 pt-4 pb-3">
          <h2 className="text-base font-semibold">{title}</h2>
          {actions}
        </div>
      )}
      <div className={flush ? '' : cx('px-5 pb-5', !title && 'pt-5')}>{children}</div>
    </section>
  );
}
export const Table = ({ head, children }) => (
  <div className="relative overflow-x-auto">
    <table className="w-full">
      <thead><tr>{head.map((h, i) => <th key={i} className="th">{h || <span className="sr-only">Actions</span>}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

const TONES = {
  good: 'bg-good-soft text-good', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad',
  brand: 'bg-brand-soft text-brand-dark', neutral: 'bg-canvas text-muted',
};
export const Badge = ({ tone = 'neutral', children }) => (
  <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[13px] font-medium whitespace-nowrap', TONES[tone])}>{children}</span>
);
const STATES = {
  running: ['good', 'Running'], stopped: ['neutral', 'Stopped'], exited: ['neutral', 'Stopped'],
  provisioning: ['brand', 'Creating'], installing: ['brand', 'Installing'], deleting: ['warn', 'Deleting'],
  error: ['bad', 'Failed'], missing: ['bad', 'Missing'], ready: ['good', 'Ready'], restarting: ['warn', 'Restarting'], starting: ['brand', 'Starting'], blocked: ['bad', 'Blocked'],
};
export function State({ value }) {
  const [tone, label] = STATES[value] || ['neutral', 'Checking'];
  return (
    <Badge tone={tone}>
      {['provisioning', 'installing', 'deleting', 'starting'].includes(value)
        ? <LoaderCircle size={12} className="animate-spin" aria-hidden />
        : <span className={cx('size-1.5 rounded-full bg-current', value === 'running' && 'pulse-dot')} aria-hidden />}
      {label}
    </Badge>
  );
}

const NOTICE = { info: [Info, 'bg-brand-soft text-brand-dark'], warn: [TriangleAlert, TONES.warn], bad: [CircleX, TONES.bad], good: [CircleCheck, TONES.good] };
export function Notice({ tone = 'info', children, className }) {
  const [Icon, style] = NOTICE[tone];
  return (
    <div className={cx('flex gap-2.5 rounded-xl px-4 py-3 text-sm', style, className)} role={tone === 'bad' ? 'alert' : undefined}>
      <Icon size={18} className="mt-px shrink-0" aria-hidden /><div className="min-w-0 break-words">{children}</div>
    </div>
  );
}
export const Empty = ({ icon: Icon, title, children, action }) => (
  <div className="flex flex-col items-center px-6 py-14 text-center">
    <span className="mb-4 grid size-12 place-items-center rounded-xl bg-brand-soft text-brand"><Icon size={22} aria-hidden /></span>
    <h3 className="font-semibold">{title}</h3>
    <p className="mt-1 mb-5 max-w-md text-muted">{children}</p>
    {action}
  </div>
);
export const Loading = ({ error }) => error
  ? <Notice tone="bad">{error.message}</Notice>
  : <div className="grid place-items-center py-20 text-muted"><LoaderCircle className="animate-spin" aria-label="Loading" /></div>;

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[13px] text-muted">{hint}</span>}
    </label>
  );
}
export function Toggle({ checked, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cx('relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-brand' : 'bg-[#a9abc2]')}>
      <span className={cx('absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform', checked && 'translate-x-5')} />
    </button>
  );
}
export function Tabs({ tabs, value, onChange }) {
  return (
    <div role="tablist" className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={value === id} onClick={() => onChange(id)}
          className={cx('-mb-px border-b-2 px-4 py-2.5 font-medium whitespace-nowrap',
            value === id ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>{label}</button>
      ))}
    </div>
  );
}
export function Meter({ label, value, max, text, calm }) {
  const share = max ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div>
      <div className="mb-1.5 flex justify-between gap-2 text-[13px]"><span className="text-muted">{label}</span><span className="font-medium tabular-nums">{text}</span></div>
      <div className="h-1.5 overflow-hidden rounded-full bg-brand-soft" role="meter" aria-label={label} aria-valuenow={Math.round(share)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cx('h-full rounded-full transition-[width] duration-700', share > 90 && !calm ? 'bg-bad' : 'bg-brand')} style={{ width: `${share}%` }} />
      </div>
    </div>
  );
}

/** Progress of something that is being created, with a moving bar because the length is unknown. */
export const Working = ({ children }) => (
  <div className="card overflow-hidden" role="status">
    <div className="working h-1.5" />
    <div className="flex items-center gap-3 px-5 py-4"><LoaderCircle size={18} className="animate-spin text-brand" aria-hidden />{children}…</div>
  </div>
);
export const Rows = ({ rows }) => (
  <dl className="space-y-2.5 text-sm">{rows.filter(Boolean).map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="shrink-0 text-muted">{k}</dt><dd className="min-w-0 text-right break-words">{v}</dd></div>)}</dl>
);
/** A setting with a title, an explanation and a control on the right. */
export const Setting = ({ title, text, children }) => (
  <div className="flex items-center justify-between gap-4 border-t border-line py-4 first:border-0 first:pt-0 last:pb-0"><div><div className="font-medium">{title}</div><p className="text-[13px] text-muted">{text}</p></div>{children}</div>
);

/** Built on <dialog>, which traps focus and closes with Escape by itself. */
export function Modal({ title, children, onClose, wide, footer, onSubmit }) {
  const ref = useRef(null);
  const id = useId();
  useEffect(() => { ref.current.showModal(); }, []);
  const Inner = onSubmit ? 'form' : 'div';
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={cx('m-auto max-h-[92dvh] w-[calc(100%-2rem)] overflow-hidden rounded-2xl bg-white text-ink backdrop:bg-ink/50', wide ? 'max-w-3xl' : 'max-w-lg')}>
      <Inner className="flex max-h-[92dvh] flex-col" onSubmit={onSubmit && ((e) => { e.preventDefault(); onSubmit(); })}>
        <div className="flex items-center justify-between gap-4 border-b border-line py-3 pr-3 pl-6">
          <h2 id={id} className="text-lg font-semibold">{title}</h2>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        <div className="space-y-5 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-6 py-4">{footer}</div>}
      </Inner>
    </dialog>
  );
}

/** Form dialog that handles the busy state and shows the server's error message. */
export function FormModal({ submit, submitLabel, danger, onClose, children, ...props }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await submit();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal {...props} onClose={() => { if (!busy) onClose(); }} onSubmit={run} footer={<>
      <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" variant={danger ? 'danger' : 'primary'} busy={busy}>{submitLabel}</Button>
    </>}>
      {children}
      {error && <Notice tone="bad">{error}</Notice>}
    </Modal>
  );
}
/** `confirmText` makes people type a name before something is destroyed for good. */
export function Confirm({ title, children, action, label, onClose, confirmText, danger = true }) {
  const [typed, setTyped] = useState('');
  const check = async () => {
    if (confirmText && typed !== confirmText) throw new Error(`Type ${confirmText} to confirm`);
    await action();
    onClose();
  };
  return (
    <FormModal title={title} submit={check} submitLabel={label} danger={danger} onClose={onClose}>
      <div>{children}</div>
      {confirmText && <Field label={<>Type <b>{confirmText}</b> to confirm</>}><input className="field" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>}
    </FormModal>
  );
}

export function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return <IconButton icon={done ? Check : Copy} label={done ? 'Copied' : label} onClick={copy} />;
}
export const Secret = ({ label, value }) => (
  <div className="flex items-center gap-3 border-t border-line py-1.5 first:border-0">
    <span className="w-32 shrink-0 text-sm text-muted">{label}</span>
    <code className="min-w-0 flex-1 text-sm break-all">{value}</code>
    <CopyButton text={String(value)} label={`Copy ${label.toLowerCase()}`} />
  </div>
);
export const Logs = ({ children }) => (
  <pre className="max-h-[60vh] overflow-auto rounded-xl bg-ink p-4 text-[13px] whitespace-pre-wrap text-white">{children || 'No output yet.'}</pre>
);

const ToastContext = createContext(null);
export const useToast = () => useContext(ToastContext);
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const show = useCallback((message, tone = 'good') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'bad' ? 9000 : 4000);
  }, []);
  return (
    <ToastContext value={show}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(26rem,calc(100%-2rem))] flex-col gap-2" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className="pointer-events-auto rounded-xl border border-line bg-white shadow-lg"><Notice tone={t.tone}>{t.message}</Notice></div>)}
      </div>
    </ToastContext>
  );
}

/** Runs a button action: returns [busyKey, run] and reports success or failure as a toast. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const run = useCallback(async (key, fn, message) => {
    setBusy(key);
    try {
      await fn();
      if (message) toast(message);
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(null);
    }
  }, [toast]);
  return [busy, run];
}
