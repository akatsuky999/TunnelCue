import type * as t from '../../types.d.ts';
export declare class FlattenedSign {
    #private;
    constructor(payload: Uint8Array);
    setProtectedHeader(protectedHeader: t.JWSHeaderParameters): this;
    setUnprotectedHeader(unprotectedHeader: t.JWSHeaderParameters): this;
    sign(key: t.KeyInput, options?: t.SignOptions): Promise<t.FlattenedJWS>;
}
