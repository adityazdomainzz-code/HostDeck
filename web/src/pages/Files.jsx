import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, File, FileArchive, FilePlus, Folder, FolderPlus, KeyRound, Pencil, Trash2, Upload } from 'lucide-react';
import { Button, Card, Confirm, Empty, Field, FormModal, IconButton, Loading, Notice, Page, Table, useToast } from '../components/ui.jsx';
import { api, del, post, useApi } from '../lib/api.js';
import { bytes, dateTime } from '../lib/format.js';

const join = (dir, name) => `${dir === '/' ? '' : dir}/${name}`;
const q = (path) => `path=${encodeURIComponent(path)}`;
const ARCHIVE = /\.(zip|tar|tgz|tar\.(gz|xz|bz2|zst))$/i;

function Editor({ base, path, onClose }) {
  const [file, setFile] = useState(null);
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  const toast = useToast();
  const dirty = file && text !== file.content;
  useEffect(() => {
    dialog.current.showModal();
    api(`${base}/content?${q(path)}`).then((f) => { setFile(f); setText(f.content); }, (err) => setError(err.message));
  }, [base, path]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const { modified } = await api(`${base}/content`, { method: 'PUT', body: { path: file.path, content: text, modified: file.modified } });
      setFile({ ...file, content: text, modified });
      toast('File saved');
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };
  const [leaving, setLeaving] = useState(false);
  const close = () => (dirty && !leaving ? setLeaving(true) : onClose());
  const keys = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      if (dirty && !busy) save();
    } else if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey) {
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b } = e.target;
      e.target.setRangeText('  ', a, b, 'end');
      setText(e.target.value);
    }
  };
  return (
    <dialog ref={dialog} aria-label={`Edit ${path}`} onCancel={(e) => { e.preventDefault(); close(); }} className="m-auto h-[88dvh] w-[calc(100%-2rem)] max-w-5xl overflow-hidden rounded-2xl bg-white text-ink backdrop:bg-ink/50">
      <div className="flex h-full flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <h2 className="min-w-0 flex-1 truncate font-mono text-sm">{path}</h2>
          {leaving && <span className="text-sm text-bad" role="alert">Changes are not saved.</span>}
          <Button small variant="secondary" onClick={close}>{leaving ? 'Close without saving' : 'Close'}</Button>
          <Button small busy={busy} disabled={!dirty} onClick={save}>Save</Button>
        </div>
        {error && <Notice tone="bad" className="m-4">{error}</Notice>}
        {file ? <textarea aria-label="File content" spellCheck={false} value={text} onChange={(e) => { setText(e.target.value); setLeaving(false); }} onKeyDown={keys} className="min-h-0 flex-1 resize-none p-5 font-mono text-sm outline-none" /> : !error && <Loading />}
      </div>
    </dialog>
  );
}

function NameDialog({ title, label, initial = '', submitLabel, submit, onClose, hint, pattern }) {
  const [value, setValue] = useState(initial);
  return (
    <FormModal title={title} submitLabel={submitLabel} onClose={onClose} submit={() => submit(value.trim())}>
      <Field label={label} hint={hint}><input className="field" value={value} onChange={(e) => setValue(e.target.value)} pattern={pattern} autoFocus required autoComplete="off" /></Field>
    </FormModal>
  );
}

/** File manager. `base` is the API to talk to, `root` the name shown for its top folder and `start` the folder to open first. */
export function Files({ base, root, start = '/', title = 'Files', intro }) {
  const [params, setParams] = useSearchParams();
  const path = params.get('path') || start;
  const { data, error, reload } = useApi(`${base}?${q(path)}`);
  const [dialog, setDialog] = useState(null);
  const [uploading, setUploading] = useState('');
  const picker = useRef(null);
  const toast = useToast();
  const go = (to) => setParams({ path: to });
  const close = () => setDialog(null);
  const done = async (message) => {
    close();
    if (message) toast(message);
    await reload();
  };
  const upload = async (files) => {
    for (const [i, file] of [...files].entries()) {
      setUploading(`Uploading ${file.name} (${i + 1} of ${files.length})…`);
      const url = `${base}/upload?${q(join(data.path, file.name))}`;
      try {
        await api(url, { method: 'PUT', raw: file });
      } catch (err) {
        if (err.status === 409) setDialog({ type: 'overwrite', file, url });
        else toast(`${file.name}: ${err.message}`, 'bad');
        if (err.status === 409) break; // continue only after the person decided
      }
    }
    setUploading('');
    reload();
  };
  const parts = (data?.path || path).split('/').filter(Boolean);
  return (
    <Page title={title} intro={intro} actions={data && <>
      <Button variant="secondary" icon={FolderPlus} onClick={() => setDialog({ type: 'folder' })}>New folder</Button>
      <Button variant="secondary" icon={FilePlus} onClick={() => setDialog({ type: 'file' })}>New file</Button>
      <Button icon={Upload} busy={!!uploading} onClick={() => picker.current.click()}>Upload</Button>
      <input ref={picker} type="file" multiple hidden onChange={(e) => { upload(e.target.files).finally(() => { e.target.value = ''; }); }} />
    </>}>
      <Card flush>
        <nav aria-label="Folder path" className="flex flex-wrap items-center gap-x-1 border-b border-line px-5 py-3 text-sm">
          <button type="button" className="font-medium text-brand" onClick={() => go('/')}>{root}</button>
          {parts.map((p, i) => <span key={i} className="flex items-center gap-1"><span className="text-muted">/</span><button type="button" className={`font-medium ${i === parts.length - 1 ? 'text-ink' : 'text-brand'}`} onClick={() => go(`/${parts.slice(0, i + 1).join('/')}`)}>{p}</button></span>)}
          {uploading && <span className="ml-auto text-muted" role="status">{uploading}</span>}
        </nav>
        {error ? <div className="p-5"><Notice tone="bad">{error.message}</Notice></div> : !data ? <Loading /> : data.entries.length === 0 ? <Empty icon={Folder} title="This folder is empty">Upload files or create a new one.</Empty> : <>
          {data.truncated && <Notice tone="warn" className="m-4">Only the first 5,000 entries are shown.</Notice>}
          <Table head={['Name', 'Size', 'Changed', 'Permissions', '']}>
            {data.entries.map((f) => {
              const full = join(data.path, f.name);
              const Icon = f.directory ? Folder : ARCHIVE.test(f.name) ? FileArchive : File;
              return (
                <tr key={f.name}>
                  <td className="td"><button type="button" disabled={!f.directory && !f.regular} className="flex items-center gap-2.5 text-left font-medium enabled:hover:text-brand" onClick={() => (f.directory ? go(full) : setDialog({ type: 'edit', full }))}><Icon size={18} className={f.directory ? 'shrink-0 text-brand' : 'shrink-0 text-muted'} aria-hidden /><span className="min-w-40 break-all">{f.name}{f.link !== null && <span className="font-normal text-muted"> → {f.link}</span>}</span></button></td>
                  <td className="td whitespace-nowrap text-muted tabular-nums">{f.directory ? '' : bytes(f.size)}</td><td className="td whitespace-nowrap text-muted">{dateTime(f.modified)}</td><td className="td font-mono text-sm text-muted">{f.mode}</td>
                  <td className="td py-1"><div className="flex justify-end">
                    {ARCHIVE.test(f.name) && f.regular && <Button small variant="secondary" className="mr-1 self-center" onClick={() => setDialog({ type: 'extract', f, full })}>Unpack</Button>}
                    {f.regular && <a href={`/api${base}/download?${q(full)}`} download aria-label={`Download ${f.name}`} title="Download" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-canvas hover:text-ink"><Download size={17} /></a>}
                    <IconButton icon={Pencil} label={`Rename ${f.name}`} onClick={() => setDialog({ type: 'rename', f, full })} />
                    <IconButton icon={KeyRound} label={`Permissions of ${f.name}`} onClick={() => setDialog({ type: 'mode', f, full })} />
                    <IconButton icon={Trash2} label={`Delete ${f.name}`} onClick={() => setDialog({ type: 'delete', f, full })} />
                  </div></td>
                </tr>
              );
            })}
          </Table>
        </>}
      </Card>
      {dialog?.type === 'edit' && <Editor base={base} path={dialog.full} onClose={() => done()} />}
      {dialog?.type === 'folder' && <NameDialog title="New folder" label="Name" pattern="[^\/]+" submitLabel="Create folder" onClose={close} submit={async (n) => { await post(`${base}/folder`, { path: join(data.path, n) }); await done(); }} />}
      {dialog?.type === 'file' && <NameDialog title="New file" label="Name" pattern="[^\/]+" submitLabel="Create file" onClose={close} submit={async (n) => { await api(`${base}/content`, { method: 'PUT', body: { path: join(data.path, n), content: '', create: true } }); await reload(); setDialog({ type: 'edit', full: join(data.path, n) }); }} />}
      {dialog?.type === 'rename' && <NameDialog title={`Rename ${dialog.f.name}`} label="New name or full path" initial={dialog.f.name} hint="Enter a full path to move it to another folder." submitLabel="Rename" onClose={close} submit={async (n) => { await post(`${base}/rename`, { from: dialog.full, to: n.startsWith('/') ? n : join(data.path, n) }); await done('Renamed'); }} />}
      {dialog?.type === 'mode' && <NameDialog title={`Permissions of ${dialog.f.name}`} label="Mode" initial={dialog.f.mode} pattern="[0-7]{3,4}" hint="For example 640 for files or 750 for folders." submitLabel="Save" onClose={close} submit={async (mode) => { await post(`${base}/permissions`, { path: dialog.full, mode }); await done('Permissions changed'); }} />}
      {dialog?.type === 'extract' && <Confirm danger={false} title={`Unpack ${dialog.f.name}?`} label="Unpack" onClose={close} action={async () => { await post(`${base}/extract`, { path: dialog.full }); await done('Archive unpacked'); }}>Files with the same name in this folder are replaced.</Confirm>}
      {dialog?.type === 'overwrite' && <Confirm title={`Replace ${dialog.file.name}?`} label="Replace file" onClose={close} action={async () => { await api(`${dialog.url}&overwrite=true`, { method: 'PUT', raw: dialog.file }); await done('File replaced'); }}>A file with this name already exists here. Files after it were not uploaded.</Confirm>}
      {dialog?.type === 'delete' && <Confirm title={`Delete ${dialog.f.name}?`} label="Delete" onClose={close} confirmText={dialog.f.directory && dialog.f.link === null ? dialog.f.name : undefined} action={async () => { await del(`${base}?${q(dialog.full)}`); await done(`${dialog.f.name} was deleted`); }}>{dialog.f.directory && dialog.f.link === null ? 'The folder and everything in it is deleted for good.' : 'The file is deleted for good.'}</Confirm>}
    </Page>
  );
}

export const ServerFiles = () => <Files base="/files" root="Server" start="/srv/www" title="File manager" intro="Every file on this server. Files you add to a website folder belong to that website." />;
