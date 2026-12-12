import { useState } from 'react';
import { forensicApi } from '../api/client';
import { Button } from '../design-system/Button';
import { Card } from '../design-system/Card';
import { anchorCheckpoint, verifyCheckpoint, type WalletProvider } from '../lib/custodyAnchor';

export function CustodyBlockchain() {
  const [hash, setHash] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action: 'anchor' | 'verify') {
    setBusy(true);
    setMessage('');
    try {
      const wallet = (window as Window & { ethereum?: WalletProvider }).ethereum;
      if (!wallet) throw new Error('Open ForenTrace in a browser with an Ethereum wallet.');
      const checkpoint = await forensicApi.getMerkleCheckpoint();
      if (!checkpoint) throw new Error('Start the ForenTrace backend to load the live custody checkpoint.');
      if (action === 'anchor') {
        const submittedHash = await anchorCheckpoint(wallet, checkpoint);
        setHash(submittedHash);
        setMessage(`Submitted checkpoint for ${checkpoint.block_count} records. Save the hash and verify it after mining.`);
      } else {
        const sender = await verifyCheckpoint(wallet, checkpoint, hash.trim());
        setMessage(sender
          ? `Current ${checkpoint.block_count}-record checkpoint matches a mined Sepolia transaction sent by ${sender}.`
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
      <div className="space-y-3">
        <h2 className="font-semibold">Blockchain checkpoint</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Anchor the current custody Merkle root and record count using an Ethereum Sepolia wallet.
          Submission requires Sepolia test ETH for gas.
        </p>
        <label className="block text-sm">
          Sepolia transaction hash
          <input
            className="mt-1 block w-full rounded border border-slate-400 bg-transparent p-2 font-mono"
            value={hash}
            onChange={event => { setHash(event.target.value); setMessage(''); }}
            disabled={busy}
            spellCheck={false}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => void run('anchor')}>Anchor current checkpoint</Button>
          <Button size="sm" variant="outline" disabled={busy || !hash.trim()} onClick={() => void run('verify')}>
            Verify transaction
          </Button>
        </div>
        <p role="status" className="break-words text-sm">{message}</p>
      </div>
    </Card>
  );
}
