// 待审核处理规则模块统一入口。
// 店小秘侧的浏览器操作（lib/dxm-review.mjs）从这里取纯逻辑函数，不要直接改 app/sku/**。
export {
  DEFAULT_PRODUCT_SHEET_PATH,
  clearProductSheetCache,
  findSheetMatches,
  getProductSheetPath,
  loadProductSheet,
  missingProductSheet,
  normalizeLookup,
  resolveProductSheetSource,
  salesNameAliases,
  setProductSheetPath,
  warehouseSkuCodes,
} from './product-sheet.mjs';
export {
  SEARCH_TYPE,
  analyzeOrderColors,
  matchSku,
  parsePieceInfo,
  parsePieces,
  pieceEvidence,
  platformPieces,
  platformStem,
  requestedPieces,
  resolveRequestedPieces,
} from './sku-match.mjs';
export { checkPairing } from './check-pairing.mjs';
export {
  DEFAULT_DECLARE_SETTINGS,
  allocateQuantities,
  countryRegion,
  declareFor,
  getDeclareSettings,
  normalizeDeclareSettings,
  setDeclareSettings,
} from './declare.mjs';
