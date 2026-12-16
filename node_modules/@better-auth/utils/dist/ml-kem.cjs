Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_bytes = require("./bytes.cjs");
const require_index = require("./index.cjs");
// src/ml-kem.ts
function getKEMSubtle() {
	const subtle = require_index.getWebcryptoSubtle();
	if (typeof subtle.encapsulateBits !== "function") throw new Error("ML-KEM is not supported: crypto.subtle.encapsulateBits is not available in this runtime");
	return subtle;
}
const parameterSets = {
	"ML-KEM-768": true,
	"ML-KEM-1024": true
};
function checkParameterSet(name) {
	if (!Object.hasOwn(parameterSets, name)) throw new TypeError(`Expected an ML-KEM-768 or ML-KEM-1024 key, got ${name}`);
	return name;
}
const mlKem = {
	generateKeyPair: async (parameterSet = "ML-KEM-768") => {
		const subtle = getKEMSubtle();
		const keyPair = await subtle.generateKey({ name: checkParameterSet(parameterSet) }, true, ["encapsulateBits", "decapsulateBits"]);
		const [privateKey, publicKey] = await Promise.all([subtle.exportKey("pkcs8", keyPair.privateKey), subtle.exportKey("spki", keyPair.publicKey)]);
		return {
			privateKey,
			publicKey
		};
	},
	importPrivateKey: async (privateKey, parameterSet, extractable = false) => {
		return await getKEMSubtle().importKey("pkcs8", require_bytes.toBufferSource(privateKey), { name: checkParameterSet(parameterSet) }, extractable, ["decapsulateBits", "decapsulateKey"]);
	},
	importPublicKey: async (publicKey, parameterSet, extractable = false) => {
		return await getKEMSubtle().importKey("spki", require_bytes.toBufferSource(publicKey), { name: checkParameterSet(parameterSet) }, extractable, ["encapsulateBits", "encapsulateKey"]);
	},
	encapsulate: async (publicKey) => {
		return await getKEMSubtle().encapsulateBits({ name: checkParameterSet(publicKey.algorithm.name) }, publicKey);
	},
	decapsulate: async (privateKey, ciphertext) => {
		return await getKEMSubtle().decapsulateBits({ name: checkParameterSet(privateKey.algorithm.name) }, privateKey, require_bytes.toBufferSource(ciphertext));
	},
	encapsulateKey: async (publicKey, sharedKeyAlgorithm, usages) => {
		return await getKEMSubtle().encapsulateKey({ name: checkParameterSet(publicKey.algorithm.name) }, publicKey, sharedKeyAlgorithm, false, usages);
	},
	decapsulateKey: async (privateKey, ciphertext, sharedKeyAlgorithm, usages) => {
		return await getKEMSubtle().decapsulateKey({ name: checkParameterSet(privateKey.algorithm.name) }, privateKey, require_bytes.toBufferSource(ciphertext), sharedKeyAlgorithm, false, usages);
	},
	exportKey: async (key, format) => {
		checkParameterSet(key.algorithm.name);
		return await getKEMSubtle().exportKey(format, key);
	}
};
exports.mlKem = mlKem;
