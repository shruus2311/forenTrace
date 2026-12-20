export interface MerkleCheckpoint {
  root_hash: string;
  block_count: number;
}

export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

const SEPOLIA = '0xaa36a7';
const transactionHashPattern = /^0x[0-9a-f]{64}$/i;
const addressPattern = /^0x[0-9a-f]{40}$/i;
const tag = Array.from('ForenTrace/custody/v1', char => char.charCodeAt(0).toString(16)).join('');


export function checkpointData(checkpoint: MerkleCheckpoint): string {
  const { root_hash, block_count } = checkpoint;
  if (!/^[0-9a-f]{64}$/i.test(root_hash) || !Number.isSafeInteger(block_count) || block_count < 1) {
    throw new Error('The backend returned an invalid custody checkpoint.');
  }
  return `0x${tag}${block_count.toString(16).padStart(16, '0')}${root_hash.toLowerCase()}`;
}

async function requireSepolia(wallet: WalletProvider) {
  if (await wallet.request({ method: 'eth_chainId' }) !== SEPOLIA) {
    throw new Error('Switch your wallet to Ethereum Sepolia.');
  }
}

export async function anchorCheckpoint(wallet: WalletProvider, checkpoint: MerkleCheckpoint) {
  const data = checkpointData(checkpoint);
  await requireSepolia(wallet);
  const accounts = await wallet.request({ method: 'eth_requestAccounts' });
  const from = Array.isArray(accounts) ? accounts[0] : undefined;
  if (typeof from !== 'string' || !addressPattern.test(from)) {
    throw new Error('Connect an Ethereum account to submit the checkpoint.');
  }
  await requireSepolia(wallet);
  const hash = await wallet.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: from, value: '0x0', data, chainId: SEPOLIA }],
  });
  if (typeof hash !== 'string' || !transactionHashPattern.test(hash)) {
    throw new Error('The wallet did not return a transaction hash.');
  }
  return hash;
}

export async function verifyCheckpoint(
  wallet: WalletProvider, getCheckpoint: (count: number) => Promise<MerkleCheckpoint | null>, hash: string,
): Promise<{ sender: string; checkpoint: MerkleCheckpoint } | null> {
  if (!transactionHashPattern.test(hash)) throw new Error('Enter a valid Ethereum transaction hash.');
  await requireSepolia(wallet);
  const [receipt, tx] = await Promise.all([
    wallet.request({ method: 'eth_getTransactionReceipt', params: [hash] }),
    wallet.request({ method: 'eth_getTransactionByHash', params: [hash] }),
  ]) as [
    { status: string; blockHash: string; transactionHash: string } | null,
    { input: string; from: string; to: string | null; value: string; blockHash: string | null; hash: string } | null,
  ];
  await requireSepolia(wallet);
  if (!receipt || !tx) return null;
  if (receipt.status !== '0x1' || !receipt.blockHash || tx.blockHash !== receipt.blockHash ||
      tx.hash.toLowerCase() !== hash.toLowerCase() ||
      receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
      !addressPattern.test(tx.from) || tx.from.toLowerCase() !== tx.to?.toLowerCase() ||
      tx.value !== '0x0' || typeof tx.input !== 'string') {
    throw new Error('The mined transaction does not match this custody checkpoint.');
  }
  const payload = tx.input.toLowerCase();
  const prefix = `0x${tag}`;
  if (!payload.startsWith(prefix) || payload.length !== prefix.length + 80 || !/^0x[0-9a-f]+$/.test(payload)) {
    throw new Error('The transaction is not a ForenTrace custody checkpoint.');
  }
  const count = Number.parseInt(payload.slice(prefix.length, prefix.length + 16), 16);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid checkpoint record count.');
  const checkpoint = await getCheckpoint(count);
  if (!checkpoint) throw new Error('The ledger cannot provide this historical checkpoint.');
  if (payload !== checkpointData(checkpoint)) throw new Error('The mined root differs from the custody ledger.');
  return { sender: tx.from, checkpoint };
}
