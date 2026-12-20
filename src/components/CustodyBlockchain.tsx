import { useEffect, useState } from 'react';
import { forensicApi } from '../api/client';
import { Button } from '../design-system/Button';
import { Card } from '../design-system/Card';
import { anchorCheckpoint, verifyCheckpoint, type MerkleCheckpoint, type WalletProvider } from '../lib/custodyAnchor';

const demoCheckpoint: MerkleCheckpoint = {
  root_hash: '447a796c90a1b31678b9c0ccb6a79ccee0d48c0ee85e05992bf5a4ae3ce0826e',
  block_count: 3,
};

export function CustodyBlockchain({ recordCount, allowSample = true }: { recordCount: number; allowSample?: boolean }) {
  const [live, setLive] = useState<MerkleCheckpoint | null>(null);
  const [loading, setLoading] = useState(true);
  const [sample, setSample] = useState(false);
  const [hash, setHash] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const checkpoint = sample ? demoCheckpoint : live;

  useEffect(() => {
    let active = true;
    setLoading(true);
    void forensicApi.getMerkleCheckpoint().then(result => {
      if (!active) return;
      setLive(result);
      setSample(allowSample && !result);
      setLoading(false);
    });
    return () => { active = false; };
  }, [recordCount, allowSample]);

  async function run(action: 'anchor' | 'verify') {
    setBusy(true);
    setMessage('');
    try {
      const wallet = (window as Window & { ethereum?: WalletProvider }).ethereum;
      if (!wallet) throw new Error('Open ForenTrace in a browser with a Sepolia-compatible Ethereum wallet.');
      if (!checkpoint) throw new Error('Select a checkpoint first.');
      if (action === 'anchor') {
        const current = sample ? demoCheckpoint : await forensicApi.getMerkleCheckpoint();
        if (!current) throw new Error('The live custody ledger is unavailable.');
        const submittedHash = await anchorCheckpoint(wallet, current);
        setHash(submittedHash);
        setMessage(`Submitted ${sample ? 'sample' : 'live'} checkpoint for ${current.block_count} records. Verify after mining.`);
      } else {
        const result = await verifyCheckpoint(wallet, count => sample
          ? Promise.resolve(count === demoCheckpoint.block_count ? demoCheckpoint : null)
          : forensicApi.getMerkleCheckpoint(count), hash.trim());
        setMessage(result
          ? `Verified ${sample ? 'sample' : 'live'} checkpoint for ${result.checkpoint.block_count} records. Sender: ${result.sender}`
          : 'Transaction is pending or unavailable on Sepolia.');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The wallet request failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-lg">Blockchain checkpoint</h2>
          <span className="rounded border border-slate-400 px-2 py-1 text-xs font-mono">ETHEREUM · SEPOLIA TESTNET</span>
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Publish the SHA-256 Merkle root and record count in a zero-value Ethereum transaction. Evidence files and custody details stay off-chain.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={sample ? 'outline' : 'primary'} disabled={!live || busy || loading} onClick={() => { setSample(false); setMessage(''); }}>Live ledger</Button>
          {allowSample && <Button size="sm" variant={sample ? 'primary' : 'outline'} disabled={busy || loading} onClick={() => { setSample(true); setMessage(''); }}>Sample ledger</Button>}
        </div>
        {!checkpoint && !loading && <p className="text-sm text-slate-500">No live checkpoint available. Record a custody transfer first.</p>}
        {checkpoint && !loading && (
          <div className="rounded-lg border border-slate-300 dark:border-slate-700 p-3 text-sm">
            <p className="font-semibold">{sample ? 'Sample checkpoint' : 'Live custody checkpoint'} · {checkpoint.block_count} records</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">MERKLE ROOT</p>
            <code className="break-all text-xs">{checkpoint.root_hash}</code>
          </div>
        )}
        {sample && !loading && <p className="text-sm text-amber-600 dark:text-amber-400">Sample ledger contains three synthetic custody records. Anchoring it demonstrates the workflow using real Sepolia transactions.</p>}
        <label className="block text-sm">
          Sepolia transaction hash
          <input
            className="mt-1 block w-full rounded border border-slate-400 bg-transparent p-2 font-mono"
            placeholder="0x..."
            value={hash}
            onChange={event => { setHash(event.target.value); setMessage(''); }}
            disabled={busy}
            spellCheck={false}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy || loading || !checkpoint} onClick={() => void run('anchor')}>Anchor checkpoint</Button>
          <Button size="sm" variant="outline" disabled={busy || loading || !checkpoint || !hash.trim()} onClick={() => void run('verify')}>Verify transaction</Button>
          {/^0x[0-9a-f]{64}$/i.test(hash.trim()) && <a className="text-sm underline" href={`https://sepolia.etherscan.io/tx/${hash.trim()}`} target="_blank" rel="noreferrer">View on Etherscan ↗</a>}
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">Anchor transactions require wallet approval and Sepolia test ETH for gas. Preserve transaction hashes for later verification.</p>
        <p role="status" className="break-words text-sm">{message}</p>
      </div>
    </Card>
  );
}
