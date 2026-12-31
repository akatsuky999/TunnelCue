import type * as t from '../../types.d.ts';
export interface Recipient {
    setUnprotectedHeader(unprotectedHeader: t.JWEHeaderParameters): Recipient;
    setKeyManagementParameters(parameters: t.JWEKeyManagementHeaderParameters): Recipient;
    addRecipient(key: t.KeyInput, options?: t.CritOption): Recipient;
    encrypt(): Promise<t.GeneralJWE>;
    done(): GeneralEncrypt;
}
export declare class GeneralEncrypt {
    #private;
    constructor(plaintext: Uint8Array);
    addRecipient(key: t.KeyInput, options?: t.CritOption): Recipient;
    setProtectedHeader(protectedHeader: t.JWEHeaderParameters): this;
    setSharedUnprotectedHeader(sharedUnprotectedHeader: t.JWEHeaderParameters): this;
    setAdditionalAuthenticatedData(aad: Uint8Array): this;
    encrypt(): Promise<t.GeneralJWE>;
}
