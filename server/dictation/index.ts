// Public interface of server/dictation; other areas import only this file.
export {
  DICTATION_ENABLED_VARIABLE,
  DICTATION_ORIGIN_VARIABLE,
  dictationOrigin,
  dictationProblems,
  isInternalOrigin,
} from "./config.ts";
export {
  createSpeechRecognizer,
  type Recognition,
  RECOGNITION_TIMEOUT_MS,
  type SpeechRecognizer,
} from "./recognizer.ts";
export { isDictationWav } from "./wav.ts";
