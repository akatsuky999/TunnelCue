import type * as t from '../../types.d.ts';
export declare class FlattenedEncrypt {
    #private;
    constructor(plaintext: Uint8Array);
    setKeyManagementParameters(parameters: t.JWEKeyManagementHeaderParameters): this;
    setProtectedHeader(protectedHeader: t.JWEHeaderParameters): this;
    setSharedUnprotectedHeader(sharedUnprotectedHeader: t.JWEHeaderParameters): this;
    setUnprotectedHeader(unprotectedHeader: t.JWEHeaderParameters): this;
    setAdditionalAuthenticatedData(aad: Uint8Array): this;
    setContentEncryptionKey(cek: Uint8Array): this;
    setInitializationVector(iv: Uint8Array): this;
    encrypt(key: t.KeyInput, options?: t.EncryptOptions): Promise<t.FlattenedJWE>;
}
