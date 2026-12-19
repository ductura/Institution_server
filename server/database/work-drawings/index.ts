export {
  createWorkDrawings,
  type WorkDrawing,
  type WorkDrawingList,
  type WorkDrawingRead,
  type WorkDrawings,
  type WorkDrawingStored,
  type WorkDrawingUpload,
  type WorkDrawingVersion,
  type WorkDrawingVersionRecord,
  type WorkDrawingWrite,
} from "./work-drawings.ts";
// The domain rules the HTTP edge applies before the port (http may not import domain,
// docs/server-map.md §2): the file type from the name and the bytes, and the bounds.
export {
  drawingMediaTypeOfFileName,
  isDwg,
  isDxf,
  isPdf,
  isWorkDrawingText,
  WORK_DRAWING_MAX_BYTES,
  WORK_DRAWING_PREVIEW_MAX_BYTES,
  WORK_DRAWING_SUMMARY_MAX,
  WORK_DRAWING_SVG_MAX_BYTES,
  WORK_DRAWING_TITLE_MAX,
  type WorkDrawingMediaType,
  type WorkDrawingPreviewType,
} from "../../domain/index.ts";
