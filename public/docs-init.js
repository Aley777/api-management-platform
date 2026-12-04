(function () {
  var p = location.pathname.replace(/\/+$/, '');
  var url = p === '/docs' ? '/openapi.json' : p + '/openapi.json';
  fetch(url).then(function (r) {
    if (!r.ok) throw new Error('not found');
    return r.json();
  }).then(function (spec) {
    document.title = spec.info.title + ' · API documentation';
    window.ui = SwaggerUIBundle({ spec: spec, dom_id: '#swagger-ui', deepLinking: true, tryItOutEnabled: true, persistAuthorization: true });
  }).catch(function () {
    document.getElementById('swagger-ui').innerHTML = '<div id="err">This documentation does not exist or is private.</div>';
  });
})();
