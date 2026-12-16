import { toBufferSource } from "./bytes.mjs";
import { getWebcryptoSubtle } from "./index.mjs";
// src/ml-dsa.ts
const parameterSets = {
	"ML-DSA-44": true,
	"ML-DSA-65": true,
	"ML-DSA-87": true
};
function checkParameterSet(name) {
	if (!Object.hasOwn(parameterSets, name)) throw new TypeError(`Expected an ML-DSA key, got ${name}`);
	return name;
}
const mlDsa = {
	generateKeyPair: async (parameterSet) => {
		const subtle = getWebcryptoSubtle();
		const keyPair = await subtle.generateKey({ name: checkParameterSet(parameterSet) }, true, ["sign", "verify"]);
		const [privateKey, publicKey] = await Promise.all([subtle.exportKey("pkcs8", keyPair.privateKey), subtle.exportKey("spki", keyPair.publicKey)]);
		return {
			privateKey,
			publicKey
		};
	},
	importPrivateKey: async (privateKey, parameterSet, extractable = false) => {
		return await getWebcryptoSubtle().importKey("pkcs8", toBufferSource(privateKey), { name: checkParameterSet(parameterSet) }, extractable, ["sign"]);
	},
	importPublicKey: async (publicKey, parameterSet, extractable = false) => {
		return await getWebcryptoSubtle().importKey("spki", toBufferSource(publicKey), { name: checkParameterSet(parameterSet) }, extractable, ["verify"]);
	},
	importJwk: async (jwk, parameterSet, extractable = false) => {
		return await getWebcryptoSubtle().importKey("jwk", jwk, { name: checkParameterSet(parameterSet) }, extractable, [jwk.priv !== void 0 ? "sign" : "verify"]);
	},
	sign: async (privateKey, data, { context } = {}) => {
		const params = {
			name: checkParameterSet(privateKey.algorithm.name),
			context: context && toBufferSource(context)
		};
		return await getWebcryptoSubtle().sign(params, privateKey, toBufferSource(data));
	},
	verify: async (publicKey, { signature, data, context }) => {
		const params = {
			name: checkParameterSet(publicKey.algorithm.name),
			context: context && toBufferSource(context)
		};
		return await getWebcryptoSubtle().verify(params, publicKey, toBufferSource(signature), toBufferSource(data));
	},
	exportKey: async (key, format) => {
		checkParameterSet(key.algorithm.name);
		return await getWebcryptoSubtle().exportKey(format, key);
	}
};
export { mlDsa };
