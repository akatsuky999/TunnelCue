import type * as t from '../../types.d.ts';
export declare class CompactSign {
    #private;
    constructor(payload: Uint8Array);
    setProtectedHeader(protectedHeader: t.CompactJWSHeaderParameters): this;
    sign(key: t.KeyInput, options?: t.SignOptions): Promise<string>;
}
