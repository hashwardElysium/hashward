/**
 * Bout en bout sur une chaîne locale (anvil) : la librairie TypeScript signe pour de vrai et les
 * contrats vérifient. Usage : RPC=http://127.0.0.1:8600 tsx scripts/e2e.ts
 * (après `forge script script/Deploy.s.sol --broadcast` sur cette chaîne).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bytesToHex, createPublicClient, createWalletClient, defineChain, hexToBytes, http, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { launchpadAbi, poolAbi, registryAbi, tokenAbi, vaultAbi, vaultFactoryAbi } from "../src/abis";
import * as D from "../src/digests";
import { KeyDomain, buildIdentity, derivationMessage, deriveSeeds, subKeyHash, subKeySign } from "../src/identity";
import { openSeal, sealDetails } from "../src/seal";
import { KeyAlreadyUsedError, leafSlot, pickLeaf, signOnce, type KV } from "../src/store";
import { sign as xmssSign, verify as xmssVerify } from "../src/xmss";

const rpc = process.env.RPC ?? "http://127.0.0.1:8600";
const dep = JSON.parse(readFileSync(resolve(process.cwd(), "../deployments/31337.json"), "utf8"));
const chain = defineChain({ id: 31337, name: "anvil", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
// compte de test public d'anvil (aucun fonds réel)
const account = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ chain, transport: http(rpc), account });
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const chainId = 31337n;

const mem = new Map<string, string>();
const kv: KV = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) };
const ok = (c: boolean, what: string) => {
  if (!c) throw new Error("FAILED: " + what);
  console.log("  ok  " + what);
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const send = async (p: any) => {
  const hash = await wallet.writeContract(p);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("tx reverted");
  return r;
};
const expectRevert = async (fn: () => Promise<unknown>, what: string) => {
  try {
    await fn();
  } catch {
    return console.log("  ok  refused: " + what);
  }
  throw new Error("FAILED (should revert): " + what);
};

async function main() {
  // --- identité dérivée du wallet (signature déterministe) + mot de passe
  const msg = derivationMessage(account.address, "localhost", 31337);
  const s1 = hexToBytes(await account.signMessage({ message: msg }));
  const s2 = hexToBytes(await account.signMessage({ message: msg }));
  ok(bytesToHex(s1) === bytesToHex(s2), "wallet signature is deterministic");
  const seeds = deriveSeeds(s1, account.address, "correct horse");
  ok(bytesToHex(deriveSeeds(s1, account.address).skSeed) !== bytesToHex(seeds.skSeed), "passphrase changes the identity");
  const t0 = Date.now();
  const id = await buildIdentity(seeds, true);
  console.log(`  identity ${id.address} built in ${Date.now() - t0} ms`);
  const root = bytesToHex(id.root);
  const pubSeed = bytesToHex(id.pubSeed);

  const idSign = (consumer: Address, leaf: number, payload: Hex, label: string) => {
    const digest = D.messageDigest({ chainId, registry: dep.registry, consumer, account: account.address, root, leaf, payload });
    return signOnce(kv, leafSlot(root, leaf), digest, label, () => bytesToHex(xmssSign(id.skSeed, id.tree, leaf, hexToBytes(digest))));
  };

  // --- enregistrement (feuille 0)
  await send({ address: dep.registry, abi: registryAbi, functionName: "register", args: [pubSeed, root, idSign(account.address, 0, D.registerPayload(pubSeed, root), "register")] });
  const onchain = await pub.readContract({ address: dep.registry, abi: registryAbi, functionName: "identityOf", args: [account.address] });
  ok(onchain[1] === root, "identity registered on-chain");

  // --- vault (clés dérivées de l'identité)
  const main0 = bytesToHex(subKeyHash(id, KeyDomain.VaultMain, 0));
  const rec0 = bytesToHex(subKeyHash(id, KeyDomain.VaultRecovery, 0));
  await send({ address: dep.vaultFactory, abi: vaultFactoryAbi, functionName: "createVault", args: [main0, rec0] });
  const vault = await pub.readContract({ address: dep.vaultFactory, abi: vaultFactoryAbi, functionName: "vaultOf", args: [account.address] });
  ok(vault !== ZERO, "vault created");

  // --- lancement scellé, mode quantum + rewards, achat du créateur de 1 HYPE
  const used = await pub.readContract({ address: dep.registry, abi: registryAbi, functionName: "usedLeaves", args: [root] });
  const leaf = pickLeaf(kv, root, used);
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  ok(leaf === 1, "next free leaf is 1");
  const token = await pub.readContract({ address: dep.launchpad, abi: launchpadAbi, functionName: "predictToken", args: [account.address, root, BigInt(leaf), salt] });
  const fields = { name: "Quantum Cat", symbol: "QCAT", uri: "ipfs://bafy-example", quote: ZERO, flags: D.FLAG_QUANTUM | D.FLAG_REWARDS, fee: 20_000 };
  const payload = D.launchPayload({ token, ...fields });
  const onchainPayload = await pub.readContract({
    address: dep.launchpad, abi: launchpadAbi, functionName: "launchPayload",
    args: [token, { ...fields, devBuy: 0n, minTokensOut: 0n, sealSalt: `0x${"00".repeat(32)}`, salt }],
  });
  ok(payload === onchainPayload, "launch payload matches the contract");

  const sealed = await sealDetails({ token, ...fields });
  await send({ address: dep.launchpad, abi: launchpadAbi, functionName: "seal", args: [D.sealCommitment(account.address, payload, sealed.key), sealed.ciphertext] });
  const sig = idSign(dep.launchpad, leaf, payload, "launch QCAT");
  const params = { ...fields, devBuy: parseEther("1"), minTokensOut: 1n, sealSalt: sealed.key, salt };
  await expectRevert(
    () => pub.simulateContract({ account, address: dep.launchpad, abi: launchpadAbi, functionName: "launch", args: [params, BigInt(leaf), sig], value: params.devBuy }),
    "sealed launch before the 60 s delay",
  );
  await pub.request({ method: "evm_increaseTime" as never, params: [61] as never });
  await pub.request({ method: "evm_mine" as never, params: [] as never });
  const rc = await send({ address: dep.launchpad, abi: launchpadAbi, functionName: "launch", args: [params, BigInt(leaf), sig], value: params.devBuy });
  console.log(`  launch gas: ${rc.gasUsed}`);
  ok((await openSeal(sealed.ciphertext, sealed.key)).token === token, "sealed announcement opens to this token");
  const inVault = await pub.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [vault] });
  ok(inVault > 0n, "dev buy landed in the quantum vault");

  // --- re-vérification de l'attestation : hors chaîne et par le contrat
  const digest = D.messageDigest({ chainId, registry: dep.registry, consumer: dep.launchpad, account: account.address, root, leaf, payload });
  ok(xmssVerify(id.root, id.pubSeed, leaf, hexToBytes(digest), hexToBytes(sig)), "attestation verifies off-chain");
  ok(await pub.readContract({ address: dep.registry, abi: registryAbi, functionName: "verify", args: [pubSeed, root, dep.launchpad, account.address, BigInt(leaf), payload, sig] }), "attestation verifies on-chain");

  // --- garde-fou : la même feuille ne signe pas un autre message
  let refused = false;
  try {
    idSign(dep.launchpad, leaf, D.launchPayload({ token, ...fields, name: "Other" }), "other");
  } catch (e) {
    refused = e instanceof KeyAlreadyUsedError;
  }
  ok(refused, "SDK refuses to sign twice with one leaf");

  // --- trading, frais, gains du vault
  await send({ address: dep.launchpad, abi: launchpadAbi, functionName: "buy", args: [token, parseEther("20"), 1n], value: parseEther("20") });
  await send({ address: dep.launchpad, abi: launchpadAbi, functionName: "collectFees", args: [token] });
  const owed = await pub.readContract({ address: token, abi: tokenAbi, functionName: "claimable", args: [vault] });
  ok(owed > 0n, `vault earned ${owed} wei of fees`);
  await send({ address: token, abi: tokenAbi, functionName: "claim", args: [vault] });
  ok((await pub.getBalance({ address: vault })) === owed, "rewards paid into the vault");

  // --- retrait du vault signé WOTS+ (clé 0 -> clé 1)
  const dest = "0x000000000000000000000000000000000000bEEF" as Address;
  const deadline = (await pub.getBlock()).timestamp + 3600n;
  const next = bytesToHex(subKeyHash(id, KeyDomain.VaultMain, 1));
  const wd = D.vaultWithdrawDigest({ chainId, vault, nonce: 0n, token: ZERO, to: dest, amount: owed, deadline, nextPubKeyHash: next });
  ok(wd === (await pub.readContract({ address: vault, abi: vaultAbi, functionName: "withdrawDigest", args: [0n, ZERO, dest, owed, deadline, next] })), "vault digest matches the contract");
  const wsig = bytesToHex(subKeySign(id, KeyDomain.VaultMain, 0, hexToBytes(wd)));
  await expectRevert(
    () => pub.simulateContract({ account, address: vault, abi: vaultAbi, functionName: "withdraw", args: [ZERO, account.address, owed, deadline, next, wsig] }),
    "vault withdrawal to another recipient",
  );
  await send({ address: vault, abi: vaultAbi, functionName: "withdraw", args: [ZERO, dest, owed, deadline, next, wsig] });
  ok((await pub.getBalance({ address: dest })) === owed, "vault withdrawal with a WOTS+ signature");

  // --- pool
  const pos = bytesToHex(subKeyHash(id, KeyDomain.Pool, 0));
  await send({ address: dep.pool, abi: poolAbi, functionName: "deposit", args: [pos], value: parseEther("2") });
  const pnext = bytesToHex(subKeyHash(id, KeyDomain.Pool, 1));
  const pd = D.poolWithdrawDigest({ chainId, pool: dep.pool, position: pos, nonce: 0n, to: dest, amount: parseEther("2"), deadline, nextPubKeyHash: pnext });
  await send({ address: dep.pool, abi: poolAbi, functionName: "withdraw", args: [pos, dest, parseEther("2"), deadline, pnext, bytesToHex(subKeySign(id, KeyDomain.Pool, 0, hexToBytes(pd)))] });
  ok((await pub.getBalance({ address: dest })) === owed + parseEther("2"), "pool withdrawal with a WOTS+ signature");

  console.log("\nALL GOOD");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
