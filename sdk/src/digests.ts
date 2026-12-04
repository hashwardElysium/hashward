/** Messages signés — mêmes encodages que les contrats. */
import { encodeAbiParameters, keccak256, stringToBytes, type Address, type Hex } from "viem";

const th = (s: string) => keccak256(stringToBytes(s));
const t = (type: string) => ({ type }) as { type: string };

export const MESSAGE_TYPEHASH = th(
  "PQMessage(uint256 chainId,address registry,address consumer,address account,bytes32 root,uint256 leaf,bytes32 payload)",
);
export const REGISTER_TYPEHASH = th("PQRegister(bytes32 pubSeed,bytes32 root)");
export const ROTATE_TYPEHASH = th("PQRotate(bytes32 newPubSeed,bytes32 newRoot)");
export const PROOF_TYPEHASH = th("PQProof(bytes32 challenge)");
export const LAUNCH_TYPEHASH = th(
  "PQLaunch(address token,bytes32 nameHash,bytes32 symbolHash,bytes32 uriHash,address quote,uint8 flags,uint24 fee)",
);
export const VAULT_WITHDRAW_TYPEHASH = th(
  "VaultWithdraw(uint256 chainId,address vault,uint256 nonce,address token,address to,uint256 amount,uint256 deadline,bytes32 nextPubKeyHash)",
);
export const VAULT_RECOVER_TYPEHASH = th(
  "VaultRecover(uint256 chainId,address vault,uint256 nonce,bytes32 newPubKeyHash,bytes32 nextRecoveryKeyHash,uint256 deadline)",
);
export const POOL_WITHDRAW_TYPEHASH = th(
  "PoolWithdraw(uint256 chainId,address pool,bytes32 position,uint256 nonce,address to,uint256 amount,uint256 deadline,bytes32 nextPubKeyHash)",
);

export const FLAG_QUANTUM = 1;
export const FLAG_REWARDS = 2;
export const FLAG_SEALED = 4;

/** Ce qu'une feuille d'identité signe réellement (PQIdentityRegistry.messageDigest). */
export function messageDigest(p: {
  chainId: bigint; registry: Address; consumer: Address; account: Address; root: Hex; leaf: number; payload: Hex;
}): Hex {
  return keccak256(
    encodeAbiParameters(
      [t("bytes32"), t("uint256"), t("address"), t("address"), t("address"), t("bytes32"), t("uint256"), t("bytes32")],
      [MESSAGE_TYPEHASH, p.chainId, p.registry, p.consumer, p.account, p.root, BigInt(p.leaf), p.payload],
    ),
  );
}

export const registerPayload = (pubSeed: Hex, root: Hex): Hex =>
  keccak256(encodeAbiParameters([t("bytes32"), t("bytes32"), t("bytes32")], [REGISTER_TYPEHASH, pubSeed, root]));

export const rotatePayload = (newPubSeed: Hex, newRoot: Hex): Hex =>
  keccak256(encodeAbiParameters([t("bytes32"), t("bytes32"), t("bytes32")], [ROTATE_TYPEHASH, newPubSeed, newRoot]));

export const proofPayload = (challenge: Hex): Hex =>
  keccak256(encodeAbiParameters([t("bytes32"), t("bytes32")], [PROOF_TYPEHASH, challenge]));

export function launchPayload(p: { token: Address; name: string; symbol: string; uri: string; quote: Address; flags: number; fee: number }): Hex {
  return keccak256(
    encodeAbiParameters(
      [t("bytes32"), t("address"), t("bytes32"), t("bytes32"), t("bytes32"), t("address"), t("uint8"), t("uint24")],
      [LAUNCH_TYPEHASH, p.token, th(p.name), th(p.symbol), th(p.uri), p.quote, p.flags, p.fee],
    ),
  );
}

/** Engagement d'un lancement scellé (PQLaunchpad.seal). */
export const sealCommitment = (creator: Address, payload: Hex, salt: Hex): Hex =>
  keccak256(encodeAbiParameters([t("address"), t("bytes32"), t("bytes32")], [creator, payload, salt]));

export function vaultWithdrawDigest(p: {
  chainId: bigint; vault: Address; nonce: bigint; token: Address; to: Address; amount: bigint; deadline: bigint; nextPubKeyHash: Hex;
}): Hex {
  return keccak256(
    encodeAbiParameters(
      [t("bytes32"), t("uint256"), t("address"), t("uint256"), t("address"), t("address"), t("uint256"), t("uint256"), t("bytes32")],
      [VAULT_WITHDRAW_TYPEHASH, p.chainId, p.vault, p.nonce, p.token, p.to, p.amount, p.deadline, p.nextPubKeyHash],
    ),
  );
}

export function vaultRecoverDigest(p: {
  chainId: bigint; vault: Address; nonce: bigint; newPubKeyHash: Hex; nextRecoveryKeyHash: Hex; deadline: bigint;
}): Hex {
  return keccak256(
    encodeAbiParameters(
      [t("bytes32"), t("uint256"), t("address"), t("uint256"), t("bytes32"), t("bytes32"), t("uint256")],
      [VAULT_RECOVER_TYPEHASH, p.chainId, p.vault, p.nonce, p.newPubKeyHash, p.nextRecoveryKeyHash, p.deadline],
    ),
  );
}

export function poolWithdrawDigest(p: {
  chainId: bigint; pool: Address; position: Hex; nonce: bigint; to: Address; amount: bigint; deadline: bigint; nextPubKeyHash: Hex;
}): Hex {
  return keccak256(
    encodeAbiParameters(
      [t("bytes32"), t("uint256"), t("address"), t("bytes32"), t("uint256"), t("address"), t("uint256"), t("uint256"), t("bytes32")],
      [POOL_WITHDRAW_TYPEHASH, p.chainId, p.pool, p.position, p.nonce, p.to, p.amount, p.deadline, p.nextPubKeyHash],
    ),
  );
}
