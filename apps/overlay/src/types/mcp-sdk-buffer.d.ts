// @modelcontextprotocol/client's bundled declarations mention Node's `Buffer` (its stdio
// ReadBuffer, which the overlay never uses). The overlay is browser code with no @types/node, and
// its tsconfig does not skip lib checks, so declare the name as a TYPE only. There is no `Buffer`
// value: any runtime use of Buffer in overlay code still fails typecheck.
type Buffer = Uint8Array;
