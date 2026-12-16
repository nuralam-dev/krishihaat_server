let _better_auth_utils = require("@better-auth/utils");
// src/crypto.ts
const algorithm = {
	name: "HMAC",
	hash: "SHA-256"
};
const importKey = (secret) => (0, _better_auth_utils.getWebcryptoSubtle)().importKey("raw", secret, algorithm, false, ["sign", "verify"]);
/**
* Keys imported from string secrets. Signing or verifying a cookie used to
* import the same secret every time. The cache holds the import promise, so
* concurrent calls for the same secret share one import. The least recently
* used key is evicted once the cache is full, so rotated secrets don't pile
* up, and a failed import is removed so the next call retries. Buffer secrets
* are not cached because the caller can change their contents.
*/
const keyCache = /* @__PURE__ */ new Map();
const KEY_CACHE_LIMIT = 64;
const getCryptoKey = async (secret) => {
	if (typeof secret !== "string") return await importKey(secret);
	const cached = keyCache.get(secret);
	if (cached) {
		keyCache.delete(secret);
		keyCache.set(secret, cached);
		return await cached;
	}
	const pending = importKey(new TextEncoder().encode(secret));
	keyCache.set(secret, pending);
	if (keyCache.size > KEY_CACHE_LIMIT) keyCache.delete(keyCache.keys().next().value);
	pending.catch(() => {
		if (keyCache.get(secret) === pending) keyCache.delete(secret);
	});
	return await pending;
};
/**
* Decodes a base64 signature, or returns `null` when it is not valid base64.
*/
const decodeSignature = (base64Signature) => {
	try {
		const signatureBinStr = atob(base64Signature);
		const signature = new Uint8Array(signatureBinStr.length);
		for (let i = 0, len = signatureBinStr.length; i < len; i++) signature[i] = signatureBinStr.charCodeAt(i);
		return signature;
	} catch {
		return null;
	}
};
const makeSignature = async (value, secret) => {
	const key = await getCryptoKey(secret);
	const signature = await (0, _better_auth_utils.getWebcryptoSubtle)().sign(algorithm.name, key, new TextEncoder().encode(value));
	return btoa(String.fromCharCode(...new Uint8Array(signature)));
};
const signCookieValue = async (value, secret) => {
	const signature = await makeSignature(value, secret);
	value = `${value}.${signature}`;
	value = encodeURIComponent(value);
	return value;
};
/**
* Verifies a decoded `value.signature` string against secrets in order,
* parsing it once. Returns `null` when it is not a well-formed signed value,
* `false` when no secret matches, and the value with the index of the first
* matching secret otherwise.
*/
const verifySignedValue = async (signedValue, secrets) => {
	if (secrets.length === 0) throw new TypeError("At least one secret is required to verify a cookie.");
	const signatureStartPos = signedValue.lastIndexOf(".");
	if (signatureStartPos < 1) return null;
	const value = signedValue.substring(0, signatureStartPos);
	const signature = signedValue.substring(signatureStartPos + 1);
	if (signature.length !== 44 || !signature.endsWith("=")) return null;
	const signatureBytes = decodeSignature(signature);
	if (!signatureBytes) return false;
	const valueBytes = new TextEncoder().encode(value);
	for (let secretIndex = 0; secretIndex < secrets.length; secretIndex++) {
		const key = await getCryptoKey(secrets[secretIndex]);
		if (await (0, _better_auth_utils.getWebcryptoSubtle)().verify(algorithm, key, signatureBytes, valueBytes)) return {
			value,
			secretIndex
		};
	}
	return false;
};
exports.signCookieValue = signCookieValue;
exports.verifySignedValue = verifySignedValue;

//# sourceMappingURL=crypto.cjs.map