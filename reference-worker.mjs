import contact from "./worker.mjs";

export default {
  scheduled: contact.scheduled,

  fetch(request, env, context) {
    if (new URL(request.url).pathname === "/api/contact") {
      return contact.fetch(request, env, context);
    }
    return env.ASSETS.fetch(request);
  },
};
