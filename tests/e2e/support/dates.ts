/** Dates in India, the time zone of the app, the seed and the test browser. Dates are YYYY-MM-DD, months YYYY-MM. */
export { addDays, istInstant, monthStart } from "../../../artifacts/api-server/src/demo/values";
import { istDate, monthStart } from "../../../artifacts/api-server/src/demo/values";

/** Today in India. */
export const today = (): string => istDate();

/** The month `offset` months away from the current one in India: month(-1) is the previous month. */
export const month = (offset = 0): string => monthStart(today(), offset).slice(0, 7);
