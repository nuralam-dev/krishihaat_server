import { ExportKeyFormat, MLKEMParameterSet, TypedArray } from "./type.mjs";
type SharedKeyAlgorithm = Parameters<SubtleCrypto["importKey"]>[2];
declare const mlKem: {
  generateKeyPair: (parameterSet?: MLKEMParameterSet) => Promise<{
    privateKey: ArrayBuffer;
    publicKey: ArrayBuffer;
  }>;
  importPrivateKey: (privateKey: ArrayBuffer | TypedArray, parameterSet: MLKEMParameterSet, extractable?: boolean) => Promise<CryptoKey>;
  importPublicKey: (publicKey: ArrayBuffer | TypedArray, parameterSet: MLKEMParameterSet, extractable?: boolean) => Promise<CryptoKey>;
  encapsulate: (publicKey: CryptoKey) => Promise<{
    sharedKey: ArrayBuffer;
    ciphertext: ArrayBuffer;
  }>;
  decapsulate: (privateKey: CryptoKey, ciphertext: ArrayBuffer | TypedArray) => Promise<ArrayBuffer>;
  encapsulateKey: (publicKey: CryptoKey, sharedKeyAlgorithm: SharedKeyAlgorithm, usages: KeyUsage[]) => Promise<{
    sharedKey: CryptoKey;
    ciphertext: ArrayBuffer;
  }>;
  decapsulateKey: (privateKey: CryptoKey, ciphertext: ArrayBuffer | TypedArray, sharedKeyAlgorithm: SharedKeyAlgorithm, usages: KeyUsage[]) => Promise<CryptoKey>;
  exportKey: <E extends Exclude<ExportKeyFormat, "raw">>(key: CryptoKey, format: E) => Promise<E extends "jwk" ? JsonWebKey : ArrayBuffer>;
};
export { mlKem };