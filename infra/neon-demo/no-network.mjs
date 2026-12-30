// Startup only checks that the process listens. No outbound connection is part of it.
import { Socket } from "node:net";
Socket.prototype.connect = function () {
  throw Error("Outbound connection refused during local startup");
};
