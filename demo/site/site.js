// Everything on this page that moves by script. Each part uses another clock on purpose.
const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) entry.target.classList.add('seen');
}, { threshold: 0.2 });
document.querySelectorAll('.reveal').forEach((element) => observer.observe(element));

// setInterval: the counter
let waves = 0;
setInterval(() => { waves += 1; document.getElementById('count').textContent = waves; }, 100);

// requestAnimationFrame and performance.now: the tide curve
const tide = document.getElementById('tide');
const pen = tide.getContext('2d');
function drawTide(now) {
  const { width, height } = tide;
  const level = (x) => height / 2 + Math.sin(x / 190 + now / 900) * 120 + Math.sin(x / 70 + now / 1400) * 18;
  pen.clearRect(0, 0, width, height);
  pen.lineWidth = 10; pen.strokeStyle = '#7fa79c'; pen.beginPath();
  for (let x = 0; x <= width; x += 8) pen.lineTo(x, level(x));
  pen.stroke();
  pen.fillStyle = '#ff5b2e'; pen.beginPath(); pen.arc(width * 0.62, level(width * 0.62), 34, 0, Math.PI * 2); pen.fill();
  requestAnimationFrame(drawTide);
}
requestAnimationFrame(drawTide);

// WebGL and Date.now: the water
const gl = document.getElementById('water').getContext('webgl', { antialias: false });
if (gl) {
  const shader = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, 'attribute vec2 p; varying vec2 v; void main(){ v = p; gl_Position = vec4(p, 0., 1.); }'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `precision mediump float; varying vec2 v; uniform float t;
    void main(){ vec2 q = v * vec2(5., 8.); float w = 0.;
      for (int i = 1; i < 5; i++) { float k = float(i); q += .5 * sin(q.yx * 1.3 + vec2(t * .9, t * .6) + k); w += sin(q.x + q.y * k * .4); }
      float s = smoothstep(.2, 2.6, w);
      gl_FragColor = vec4(mix(vec3(.063, .188, .184), vec3(.874, .914, .894), s), 1.); }`));
  gl.linkProgram(program); gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(program, 0, 'p'); gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);
  const time = gl.getUniformLocation(program, 't');
  const start = Date.now();
  const drawWater = () => { gl.uniform1f(time, (Date.now() - start) / 1000); gl.drawArrays(gl.TRIANGLES, 0, 3); requestAnimationFrame(drawWater); };
  requestAnimationFrame(drawWater);
}
