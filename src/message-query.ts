/** Require explicit offsets for times so server timezone cannot change a query. */
export function parseBoundary(value:string|undefined):number|undefined {
 if(value===undefined)return undefined;
 if(!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value))throw new Error('Use ISO dates or timestamps with a timezone offset.');
 const day=value.slice(0,10);if(new Date(`${day}T00:00:00Z`).toISOString().slice(0,10)!==day)throw new Error('Invalid calendar date.');
 const ms=Date.parse(value);if(!Number.isFinite(ms)||ms<0)throw new Error('Invalid date.');return ms;
}
