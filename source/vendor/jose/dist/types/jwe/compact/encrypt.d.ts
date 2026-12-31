import type * as t from '../../types.d.ts';
export declare class CompactEncrypt {
    #private;
    constructor(plaintext: Uint8Array);
    setContentEncryptionKey(cek: Uint8Array): this;
    setInitializationVector(iv: Uint8Array): this;
    setProtectedHeader(protectedHeader: t.CompactJWEHeaderParameters): this;
    setKeyManagementParameters(parameters: t.JWEKeyManagementHeaderParameters): this;
    encrypt(key: t.KeyInput, options?: t.EncryptOptions): Promise<string>;
}
