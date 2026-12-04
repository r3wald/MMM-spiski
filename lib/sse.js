/**
 * Incremental parser for Server-Sent Events.
 *
 * `feed` takes decoded text in arbitrary chunks and calls `onEvent` with the
 * data of every complete event. Comments (heartbeats) and events without data
 * are skipped.
 */
function createSseParser(onEvent) {
  let buffer = ""
  let data = []

  const handleLine = (line) => {
    if (line === "") {
      if (data.length > 0) onEvent(data.join("\n"))
      data = []
      return
    }
    if (line.startsWith(":")) return
    const colon = line.indexOf(":")
    const field = colon < 0 ? line : line.slice(0, colon)
    if (field !== "data") return
    const value = colon < 0 ? "" : line.slice(colon + 1)
    data.push(value.startsWith(" ") ? value.slice(1) : value)
  }

  return {
    feed(text) {
      buffer += text
      let match
      // A lone \r at the end may be the first half of \r\n: wait for more.
      while ((match = /\r\n|\n|\r(?!$)/.exec(buffer)) !== null) {
        handleLine(buffer.slice(0, match.index))
        buffer = buffer.slice(match.index + match[0].length)
      }
    },
  }
}

module.exports = { createSseParser }
