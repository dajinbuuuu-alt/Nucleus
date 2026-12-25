// Static sample-data preview of Nucleus. The built renderer uses sample data in the browser.
export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request)
  }
}
