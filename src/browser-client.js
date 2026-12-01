import noVNC from '@novnc/novnc/lib/rfb.js';
// The npm package ships CommonJS with a nested default export.
const RFB = noVNC.default ?? noVNC;
export default RFB;
