import type * as t from '../../types.d.ts';
export interface Signature {
    setProtectedHeader(protectedHeader: t.JWSHeaderParameters): Signature;
    setUnprotectedHeader(unprotectedHeader: t.JWSHeaderParameters): Signature;
    addSignature(key: t.KeyInput, options?: t.SignOptions): Signature;
    sign(): Promise<t.GeneralJWS>;
    done(): GeneralSign;
}
export declare class GeneralSign {
    #private;
    constructor(payload: Uint8Array);
    addSignature(key: t.KeyInput, options?: t.SignOptions): Signature;
    sign(): Promise<t.GeneralJWS>;
}
