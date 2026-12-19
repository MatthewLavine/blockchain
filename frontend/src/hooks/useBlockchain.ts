import { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { ec as EC } from 'elliptic';
import SHA256 from 'crypto-js/sha256';

const ec = new EC('secp256k1');
const API_BASE = (import.meta.env.VITE_API_BASE || 'http://localhost:7000').replace(/\/$/, '');
const UNITS_PER_COIN = 1000000;

export interface Transaction {
  fromAddress: string | null;
  toAddress: string;
  amount: number;
  fee: number;
  timestamp: number;
  nonce: number;
  signature: string;
}

export interface Block {
  index: number;
  timestamp: number;
  transactions: Transaction[];
  previousHash: string;
  hash: string;
  nonce: number;
}

function initSavedWallet() {
  const savedPrivateKey = localStorage.getItem('walletPrivateKey');
  if (savedPrivateKey) {
    const key = ec.keyFromPrivate(savedPrivateKey);
    return { key, address: key.getPublic('hex') };
  }
  const key = ec.genKeyPair();
  localStorage.setItem('walletPrivateKey', key.getPrivate('hex'));
  return { key, address: key.getPublic('hex') };
}

export function useBlockchain() {
  // Wallet State
  const [initialWallet] = useState(() => initSavedWallet());
  const [keyPair, setKeyPair] = useState<EC.KeyPair | null>(initialWallet.key);
  const [walletAddress, setWalletAddress] = useState(initialWallet.address);
  const [balance, setBalance] = useState(0);
  const [walletType, setWalletType] = useState<'saved' | 'temporary'>('saved');
  const [hasSavedWallet, setHasSavedWallet] = useState(true);

  // Blockchain State
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [pendingTransactions, setPendingTransactions] = useState<Transaction[]>([]);
  const [peers, setPeers] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isMining, setIsMining] = useState(false);
  const [miningReward, setMiningReward] = useState(100);
  const [minTransactionFee, setMinTransactionFee] = useState(0.001);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Helper for consistent error handling (including rate limits)
  const handleApiError = useCallback((err: unknown, fallback: string) => {
    if (axios.isAxiosError(err)) {
      const data = err.response?.data as { error?: string; message?: string } | undefined;
      if (err.response?.status === 429) {
        return data?.error || 'Too many requests. Please slow down.';
      }
      return data?.error || data?.message || fallback;
    }
    return fallback;
  }, []);

  const generateSavedWallet = useCallback(() => {
    const key = ec.genKeyPair();
    localStorage.setItem('walletPrivateKey', key.getPrivate('hex'));
    setKeyPair(key);
    setWalletAddress(key.getPublic('hex'));
    setWalletType('saved');
    setHasSavedWallet(true);
    setBalance(0);
  }, []);

  const generateTemporaryWallet = useCallback(() => {
    const key = ec.genKeyPair();
    setKeyPair(key);
    setWalletAddress(key.getPublic('hex'));
    setWalletType('temporary');
    setBalance(0);
  }, []);

  const loadSavedWallet = useCallback(() => {
    const savedPrivateKey = localStorage.getItem('walletPrivateKey');
    if (savedPrivateKey) {
      const key = ec.keyFromPrivate(savedPrivateKey);
      setKeyPair(key);
      setWalletAddress(key.getPublic('hex'));
      setWalletType('saved');
      setBalance(0);
    }
  }, []);

  const fetchData = useCallback(async (silent = false) => {
    if (!walletAddress) return;
    const startTime = Date.now();
    if (!silent) setIsLoading(true);

    try {
      const [blocksRes, balanceRes, pendingRes, peersRes, infoRes] = await Promise.all([
        axios.get(`${API_BASE}/blocks`),
        axios.get(`${API_BASE}/balance/${walletAddress}`),
        axios.get(`${API_BASE}/pending`),
        axios.get(`${API_BASE}/peers`),
        axios.get(`${API_BASE}/info`)
      ]);

      // Convert atomic units back to AGC for display
      const hydratedBlocks = blocksRes.data.map((block: Block) => ({
        ...block,
        transactions: block.transactions.map(tx => ({
          ...tx,
          amount: tx.amount / UNITS_PER_COIN,
          fee: tx.fee / UNITS_PER_COIN
        }))
      }));

      setBlocks(hydratedBlocks.reverse());
      setBalance(balanceRes.data.balance / UNITS_PER_COIN);
      setPendingTransactions(pendingRes.data.map((tx: Transaction) => ({
        ...tx,
        amount: tx.amount / UNITS_PER_COIN,
        fee: tx.fee / UNITS_PER_COIN
      })));

      setPeers(peersRes.data);
      setMiningReward(infoRes.data.miningReward / UNITS_PER_COIN);
      setMinTransactionFee(infoRes.data.minTransactionFee / UNITS_PER_COIN);
      setError('');
    } catch (err) {
      if (!silent) setError(handleApiError(err, 'Failed to connect to the blockchain node.'));
    } finally {
      if (!silent) {
        const elapsedTime = Date.now() - startTime;
        const waitTime = Math.max(0, 600 - elapsedTime);
        setTimeout(() => setIsLoading(false), waitTime);
      }
    }
  }, [walletAddress]);

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      void fetchData();
    }, 0);
    const interval = setInterval(() => {
      void fetchData(true);
    }, 3000);
    return () => {
      clearTimeout(timeoutId);
      clearInterval(interval);
    };
  }, [fetchData]);

  const sendTransaction = async (recipient: string, amount: number, fee: number) => {
    if (!keyPair || !recipient || !amount) return false;
    try {
      // 1. Fetch the next expected nonce for this account
      const nonceRes = await axios.get(`${API_BASE}/nonce/${walletAddress}`);
      const nonce = nonceRes.data.nextNonce;

      const timestamp = Date.now();
      // Convert user input (AGC) to atomic units for the backend
      const atomicAmount = Math.round(amount * UNITS_PER_COIN);
      const atomicFee = Math.round(fee * UNITS_PER_COIN);
      const tx = { fromAddress: walletAddress, toAddress: recipient, amount: atomicAmount, fee: atomicFee, timestamp, nonce };

      // 2. Hash the transaction (must include fee to match backend calculateHash)
      const hash = SHA256(`${tx.fromAddress}|${tx.toAddress}|${tx.amount}|${tx.fee}|${tx.timestamp}|${tx.nonce}`).toString();

      // 3. Sign the hash
      const signature = keyPair.sign(hash, 'hex').toDER('hex');

      await axios.post(`${API_BASE}/transaction`, { ...tx, signature });
      setSuccess('Transaction submitted to the pending pool!');
      fetchData();
      setTimeout(() => setSuccess(''), 5000);
      return true;
    } catch (err) {
      setError(handleApiError(err, 'Failed to submit transaction.'));
      setTimeout(() => setError(''), 5000);
      return false;
    }
  };

  const mineBlock = async () => {
    setIsMining(true);
    try {
      await axios.post(`${API_BASE}/mine`, { rewardAddress: walletAddress });
      setSuccess('Block successfully mined! You received a reward.');
      fetchData();
      setTimeout(() => setSuccess(''), 5000);
    } catch (err) {
      setError(handleApiError(err, 'Mining failed.'));
      setTimeout(() => setError(''), 5000);
    } finally {
      setIsMining(false);
    }
  };

  const addPeer = async (peerUrl: string) => {
    try {
      await axios.post(`${API_BASE}/addPeer`, { peer: peerUrl });
      setSuccess('Peer connection attempted.');
      fetchData();
      setTimeout(() => setSuccess(''), 5000);
    } catch (err) {
      setError(handleApiError(err, 'Failed to add peer.'));
      setTimeout(() => setError(''), 5000);
    }
  };

  const resetChain = async () => {
    setIsLoading(true);
    setError('');
    try {
      const response = await axios.post(`${API_BASE}/reset`);
      setSuccess(response.data.message);
      await fetchData();
    } catch (err) {
      setError(handleApiError(err, 'Failed to reset blockchain.'));
    } finally {
      setIsLoading(false);
      setTimeout(() => {
        setSuccess('');
        setError('');
      }, 5000);
    }
  };

  const pendingOutgoing = pendingTransactions
    .filter(tx => tx.fromAddress === walletAddress)
    .reduce((sum, tx) => sum + tx.amount + tx.fee, 0);

  const pendingIncoming = pendingTransactions
    .filter(tx => tx.toAddress === walletAddress)
    .reduce((sum, tx) => sum + tx.amount, 0);

  const netPending = pendingIncoming - pendingOutgoing;
  const hasPending = Math.abs(netPending) > 0.0000001;

  const effectiveBalance = balance - pendingOutgoing;

  return {
    walletAddress,
    balance,
    effectiveBalance,
    netPending,
    hasPending,
    blocks,
    pendingTransactions,
    peers,
    isLoading,
    isMining,
    error,
    success,
    fetchData,
    sendTransaction,
    mineBlock,
    addPeer,
    resetChain,
    miningReward,
    minTransactionFee,
    walletType,
    hasSavedWallet,
    generateSavedWallet,
    generateTemporaryWallet,
    loadSavedWallet
  };
}
