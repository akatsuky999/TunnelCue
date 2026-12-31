import type * as t from '../types.d.ts';
export type ImportedJWK<JWKType extends t.JWK> = JWKType extends {
    kty: 'oct';
} ? Uint8Array : JWKType extends {
    kty: 'AKP' | 'EC' | 'OKP' | 'RSA';
} ? t.CryptoKey : t.CryptoKey | Uint8Array;
export interface KeyImportOptions {
    extractable?: boolean;
}
export type ImportRawSeedAlgorithm = 'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87' | (string & {});
export type ImportRawPublicAlgorithm = 'ES256' | 'ES384' | 'ES512' | 'EdDSA' | 'Ed25519' | 'ECDH-ES' | 'ECDH-ES+A128KW' | 'ECDH-ES+A192KW' | 'ECDH-ES+A256KW' | ImportRawSeedAlgorithm;
export type RawPublicKeyImportCurve = 'P-256' | 'P-384' | 'P-521' | 'Ed25519' | 'X25519' | (string & {});
export interface RawPublicKeyImportOptions extends KeyImportOptions {
    crv?: RawPublicKeyImportCurve;
}
export declare function importRawPublic(publicKey: Uint8Array, alg: ImportRawPublicAlgorithm, options?: RawPublicKeyImportOptions): Promise<t.CryptoKey>;
export declare function importRawSeed(seed: Uint8Array, alg: ImportRawSeedAlgorithm, options?: KeyImportOptions): Promise<t.CryptoKey>;
export declare function importSPKI(spki: string, alg: string, options?: KeyImportOptions): Promise<t.CryptoKey>;
export declare function importX509(x509: string, alg: string, options?: KeyImportOptions): Promise<t.CryptoKey>;
export declare function importPKCS8(pkcs8: string, alg: string, options?: KeyImportOptions): Promise<t.CryptoKey>;
export declare function importJWK<JWKType extends t.JWK>(jwk: JWKType, alg?: string, options?: KeyImportOptions): Promise<ImportedJWK<JWKType>>;
