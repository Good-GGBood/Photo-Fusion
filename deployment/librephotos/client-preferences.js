// Preserve Photo Fusion's existing preference: favorites without star ratings.
// Only adapt the complete client's own user profile; never change stored scores.
(() => {
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await original(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (url.origin !== location.origin || method !== 'GET' || !/\/api\/user\/\d+\/$/.test(url.pathname) || !response.ok) return response;
    const profile = await response.clone().json();
    if (!profile || !Object.hasOwn(profile, 'rating_mode')) return response;
    const headers = new Headers(response.headers);headers.delete('content-length');headers.delete('content-encoding');
    return new Response(JSON.stringify({...profile,rating_mode:'favorite'}), {status:response.status,statusText:response.statusText,headers});
  };
})();
