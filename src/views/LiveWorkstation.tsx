import { useEffect, useRef, useState } from 'react';
import { BrandLogo } from '../components/brand/BrandLogo';
import { ThemeToggle } from '../design-system/ThemeToggle';
import { Button } from '../design-system/Button';
import { Card } from '../design-system/Card';
import { CustodyBlockchain } from '../components/CustodyBlockchain';
import { requestJson, type LiveCustodyRecord } from '../api/client';

type User = { username: string; role: string };
type Evidence = { id: string; name: string; case_id: string; size: number; sha256: string; sha512: string; uploaded_by: string; created_at: string };
type Audit = { id: number; timestamp: string; actor: string; action: string; evidence_id: string; detail: string };
type Analysis = { evidence_id: string; sha256: string; verified: boolean; size: number; analyzed_at: string; file_type: string; entropy: number; hex_preview: string; printable_strings: string[]; packet_summary: Record<string, unknown> | null; log_summary?: Record<string, unknown> };
const cloud = import.meta.env.MODE === 'cloudflare';
const inputStyle = 'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-2.5 text-sm';
const jsonPost = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function LiveWorkstation() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const expired = () => { setUser(null); setError('Session expired. Sign in again.'); };
    window.addEventListener('forentrace-session-expired', expired);
    requestJson<User>('/auth/me').then(setUser).catch(() => setUser(null)).finally(() => setChecking(false));
    return () => window.removeEventListener('forentrace-session-expired', expired);
  }, []);

  async function login(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      setUser(await requestJson<User>('/auth/login', jsonPost({ username, password })));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Sign-in failed');
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await requestJson('/auth/logout', { method: 'POST' });
      setUser(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to sign out');
    }
  }

  if (checking) return <div className="min-h-screen grid place-items-center dark:bg-[#111318] dark:text-white">Checking session…</div>;
  if (!user) return (
    <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111318] text-slate-900 dark:text-slate-100 grid place-items-center p-6">
      <div className="w-full max-w-md space-y-5">
        <div className="flex justify-between items-center"><BrandLogo variant="compact" size="md" /><ThemeToggle variant="segmented" /></div>
        <Card>
          <form className="space-y-4" onSubmit={login}>
            <div><h1 className="text-xl font-semibold">Investigator sign in</h1><p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Use your provisioned ForenTrace account.</p></div>
            <label className="block text-sm">{cloud ? 'Investigator email' : 'Username'}<input className={inputStyle} required type={cloud ? 'email' : 'text'} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></label>
            <label className="block text-sm">Password<input className={inputStyle} required type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
            {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
            <Button type="submit" variant="primary" className="w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
          </form>
        </Card>
      </div>
    </div>
  );

  return <Investigation user={user} onLogout={logout} sessionError={error} />;
}

function Investigation({ user, onLogout, sessionError }: { user: User; onLogout: () => void; sessionError: string }) {
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [custody, setCustody] = useState<LiveCustodyRecord[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [tab, setTab] = useState<'evidence' | 'custody' | 'audit'>('evidence');
  const [selectedId, setSelectedId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [caseId, setCaseId] = useState('');
  const [recipient, setRecipient] = useState('');
  const [purpose, setPurpose] = useState('');
  const [location, setLocation] = useState('');
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [verification, setVerification] = useState<Record<string, unknown> | null>(null);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const selected = evidence.find(item => item.id === selectedId);

  async function refresh() {
    const [items, records, events] = await Promise.all([
      requestJson<Evidence[]>('/investigation/evidence'),
      requestJson<LiveCustodyRecord[]>('/custody'),
      requestJson<Audit[]>('/investigation/audit'),
    ]);
    setEvidence(items);
    setCustody(records);
    setAudit(events);
    setSelectedId(previous => previous || items[0]?.id || '');
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setFeedback('');
    try { await action(); } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Request failed');
    } finally { setBusy(false); }
  }

  useEffect(() => { void run(refresh); }, []);

  function select(id: string) {
    setSelectedId(id);
    setAnalysis(null);
    setVerification(null);
  }

  function upload(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    void run(async () => {
      const query = new URLSearchParams({ name: file.name, case_id: caseId });
      const item = await requestJson<Evidence>(`/investigation/evidence?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
      });
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      await refresh();
      select(item.id);
      setFeedback('Evidence ingested and hashed.');
    });
  }

  function exportAnalysis() {
    if (!analysis || !selected) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ evidence: selected, analysis }, null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `forentrace-${selected.id}-analysis.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="min-h-screen bg-[#F5F6F8] dark:bg-[#111318] text-slate-900 dark:text-slate-100">
      <header className="border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-[#171B22] p-4">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <BrandLogo variant="compact" size="sm" />
          <div className="flex items-center gap-3 text-sm"><span className="font-mono text-xs">{user.username} · {user.role}</span><ThemeToggle variant="segmented" /><Button onClick={onLogout} size="sm">Sign out</Button></div>
        </div>
      </header>
      <main className="max-w-6xl mx-auto p-4 md:p-8 space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h1 className="text-2xl font-bold">Investigation workspace</h1><p className="text-sm text-slate-500 dark:text-slate-400 mt-1">Authenticated evidence ingestion, analysis and custody.</p></div>
          <div className="flex gap-2">{(['evidence','custody','audit'] as const).map(item => <Button key={item} variant={tab === item ? 'primary' : 'outline'} onClick={() => setTab(item)}>{item === 'evidence' ? 'Evidence & analysis' : item === 'custody' ? 'Chain of custody' : 'Audit trail'}</Button>)}</div>
        </div>
        {(error || sessionError) && <p role="alert" className="text-red-500 text-sm">{error || sessionError}</p>}
        {feedback && <p role="status" className="text-emerald-600 dark:text-emerald-400 text-sm">{feedback}</p>}
        {tab === 'evidence' && <>
          <div className="grid lg:grid-cols-2 gap-4">
            <Card title="Ingest evidence">
              <form className="space-y-3" onSubmit={upload}>
                <label className="block text-sm">Case identifier<input required maxLength={100} className={inputStyle} value={caseId} onChange={e => setCaseId(e.target.value)} /></label>
                <label className="block text-sm">Evidence file<input required type="file" className={inputStyle} onChange={e => setFile(e.target.files?.[0] || null)} ref={fileInput} /></label>
                <p className="text-xs text-slate-500">{cloud ? 'Free-tier upload limit: 128 KiB per file. The server stores the original bytes and computes SHA-256 and SHA-512.' : 'Upload an acquired file (up to 25 MiB by default). The server stores the original bytes and computes SHA-256 and SHA-512.'}</p>
                <Button variant="primary" type="submit" disabled={busy || !file}>Ingest and hash</Button>
              </form>
            </Card>
            <Card title={`Evidence vault · ${evidence.length}`}>
              <div className="max-h-64 overflow-y-auto space-y-2">
                {evidence.length === 0 && <p className="text-sm text-slate-500">No evidence uploaded.</p>}
                {evidence.map(item => <button className={`w-full text-left rounded-md border p-3 text-sm ${selectedId === item.id ? 'border-sky-500' : 'border-slate-300 dark:border-slate-700'}`} key={item.id} onClick={() => select(item.id)} disabled={busy}><div className="font-semibold break-all">{item.name}</div><p className="text-xs text-slate-500">{item.case_id} · {item.size.toLocaleString()} bytes</p></button>)}
              </div>
            </Card>
          </div>
          {selected && <>
            <Card title={selected.name}>
              <div className="space-y-3 text-sm">
                <p>SHA-256 <code className="block break-all font-mono text-xs">{selected.sha256}</code></p>
                <p>SHA-512 <code className="block break-all font-mono text-xs">{selected.sha512}</code></p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" disabled={busy} onClick={() => void run(async () => { setAnalysis(await requestJson<Analysis>(`/investigation/evidence/${selected.id}/analyze`, { method:'POST' })); await refresh(); })}>Run forensic analysis</Button>
                  <Button disabled={busy} onClick={() => void run(async () => { setVerification(await requestJson(`/investigation/evidence/${selected.id}/verify`, { method:'POST' })); await refresh(); })}>Verify integrity</Button>
                </div>
                {verification && <pre className="text-xs whitespace-pre-wrap break-all">{JSON.stringify(verification, null, 2)}</pre>}
              </div>
            </Card>
            {analysis && <Card title="Verified forensic analysis">
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3"><div>File signature <strong className="block">{analysis.file_type}</strong></div><div>Entropy <strong className="block">{analysis.entropy} bits/byte</strong></div><div>Integrity <strong className="block text-emerald-500">Verified</strong></div></div>
                <p className="text-xs text-slate-500">Entropy is a byte distribution metric. File signature and extracted strings are indicators for further review.</p>
                <p className="font-semibold">Hex preview</p><pre className="text-xs whitespace-pre-wrap break-all">{analysis.hex_preview}</pre>
                <p className="font-semibold">Printable strings</p><pre className="text-xs whitespace-pre-wrap break-all max-h-60 overflow-y-auto">{analysis.printable_strings.join('\n') || 'No matching strings'}</pre>
                {analysis.packet_summary && <><p className="font-semibold">PCAP summary</p><pre className="text-xs whitespace-pre-wrap">{JSON.stringify(analysis.packet_summary, null, 2)}</pre></>}
                {analysis.log_summary && <><p className="font-semibold">Log summary</p><pre className="text-xs whitespace-pre-wrap">{JSON.stringify(analysis.log_summary, null, 2)}</pre></>}
                <Button onClick={exportAnalysis}>Export JSON report</Button>
              </div>
            </Card>}
            <Card title="Record custody transfer">
              <form className="space-y-3" onSubmit={event => { event.preventDefault(); void run(async () => {
                await requestJson(`/investigation/evidence/${selected.id}/transfer`, jsonPost({ recipient, purpose, location }));
                setRecipient(''); setPurpose(''); setLocation(''); await refresh(); setFeedback('Custody transfer recorded.');
              }); }}>
                <label className="block text-sm">Recipient<input required maxLength={200} className={inputStyle} value={recipient} onChange={e => setRecipient(e.target.value)} /></label>
                <label className="block text-sm">Purpose<input required maxLength={1000} className={inputStyle} value={purpose} onChange={e => setPurpose(e.target.value)} /></label>
                <label className="block text-sm">Location<input required maxLength={200} className={inputStyle} value={location} onChange={e => setLocation(e.target.value)} /></label>
                <Button type="submit" variant="primary" disabled={busy}>Record transfer</Button>
              </form>
            </Card>
          </>}
        </>}
        {tab === 'custody' && <>
          <CustodyBlockchain recordCount={custody.length} allowSample={false} />
          <Card title="Custody records">{custody.length === 0 && <p className="text-sm text-slate-500">No custody transfers recorded.</p>}{custody.map(record => <div key={record.id} className="border-b border-slate-300 dark:border-slate-700 py-3 text-sm space-y-1"><p className="font-semibold">{record.record_number} · {record.evidence_name}</p><p>{record.transferred_from} → {record.transferred_to}</p><p className="whitespace-pre-wrap break-words">{record.purpose}</p><code className="text-xs break-all">{record.block_hash}</code></div>)}</Card>
        </>}
        {tab === 'audit' && <Card title="Investigation audit trail">{audit.length === 0 && <p className="text-sm text-slate-500">No events recorded.</p>}{audit.map(event => <div className="border-b border-slate-300 dark:border-slate-700 py-3 text-sm" key={event.id}><p><strong>{event.action}</strong> · {event.actor} · {event.timestamp}</p><p className="text-xs break-all">{event.evidence_id} · {event.detail}</p></div>)}</Card>}
      </main>
    </div>
  );
}
