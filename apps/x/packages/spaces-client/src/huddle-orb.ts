import type { AgentTint } from './huddle-orb-tint.js';

// The huddle's orb (2026-12-01, the user on the design canvas: "the liquid one looks so good, we are
// gonna use that"): silk moving inside glass, drawn by one fragment shader. It takes the agent's own
// metal (huddle-orb-tint.ts), and everything it shows is eased, so a state change is never a jump.
//
// Here since 2026-12-14 (Gagan: the phone's orb "looks similar, but not exactly like web"), so the
// desktop's canvas (renderer lib/huddle-orb.ts) and the phone's GL view (expo-gl, mobile
// components/huddle/orb.tsx) run this one shader with this one easing. Each function is marked
// 'worklet' so the phone runs it on its UI thread, every frame, without the JS thread; elsewhere the
// directive is an unused string.

export type OrbMode = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking';

export const ORB_VERTEX = 'attribute vec2 a;varying vec2 u;void main(){u=a;gl_Position=vec4(a,0.,1.);}';

// sn: 3D simplex noise (Ashima Arts, webgl-noise, MIT).
export const ORB_FRAGMENT = `precision highp float;
uniform float uT,uSpin,uLevel,uHear,uSpeak,uThink,uLight,uPx;
uniform vec3 uTint,uDrift;
varying vec2 u;
vec3 m289(vec3 x){return x-floor(x/289.)*289.;}
vec4 m289(vec4 x){return x-floor(x/289.)*289.;}
vec4 perm(vec4 x){return m289(((x*34.)+1.)*x);}
float sn(vec3 v){
  const vec2 C=vec2(1./6.,1./3.);const vec4 D=vec4(0.,.5,1.,2.);
  vec3 i=floor(v+dot(v,C.yyy));vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);vec3 l=1.-g;vec3 i1=min(g.xyz,l.zxy);vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;vec3 x2=x0-i2+C.yyy;vec3 x3=x0-D.yyy;i=m289(i);
  vec4 p=perm(perm(perm(i.z+vec4(0.,i1.z,i2.z,1.))+i.y+vec4(0.,i1.y,i2.y,1.))+i.x+vec4(0.,i1.x,i2.x,1.));
  float n_=.142857142857;vec3 ns=n_*D.wyz-D.xzx;vec4 j=p-49.*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);vec4 y_=floor(j-7.*x_);vec4 x=x_*ns.x+ns.yyyy;vec4 y=y_*ns.x+ns.yyyy;vec4 h=1.-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);vec4 b1=vec4(x.zw,y.zw);vec4 s0=floor(b0)*2.+1.;vec4 s1=floor(b1)*2.+1.;vec4 sh=-step(h,vec4(0.));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);vec3 p1=vec3(a0.zw,h.y);vec3 p2=vec3(a1.xy,h.z);vec3 p3=vec3(a1.zw,h.w);
  vec4 nm=1.79284291400159-.85373472095314*vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3));
  p0*=nm.x;p1*=nm.y;p2*=nm.z;p3*=nm.w;
  vec4 m=max(.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);m=m*m;
  return 42.*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fb(vec3 p){return sn(p)*.75+sn(p*1.9+7.)*.16;}
void main(){
  float r=length(u);
  if(r>1.){gl_FragColor=vec4(0.);return;}
  vec3 dir=vec3(u/max(r,1e-4),0.);
  float R=.66*(1.+sn(dir*.95+vec3(0.,0.,uT*.4))*(.008+.026*uSpeak*uLevel)+.03*uSpeak*uLevel-.035*uHear*uLevel);
  float e=2.2/uPx;
  float mask=smoothstep(R+e,R-e,r);
  float glow=exp(-max(r-R,0.)*9.)*(1.-mask)*(.05+.2*uSpeak*(.3+uLevel))*smoothstep(1.,.8,r)*(1.-uLight*.4);
  // Outside the glass there is only its glow: the silk is not worked out there.
  if(mask<=0.){gl_FragColor=vec4(uTint*glow,glow);return;}
  float z=sqrt(max(R*R-r*r,0.))/R;vec3 p=vec3(u/R,z);
  float cs=cos(uSpin),ss=sin(uSpin);vec3 q=vec3(cs*p.x+ss*p.z,p.y,-ss*p.x+cs*p.z);
  float en=.25+.75*uSpeak*uLevel+.45*uHear*uLevel;
  vec3 w=vec3(fb(q*.55+vec3(0.,uT*.16,0.)),fb(q*.55+vec3(5.2,-uT*.14,1.3)),fb(q*.55+vec3(1.7,9.2,uT*.12)));
  float f=fb(q*.5+w*(.75+.45*en)+vec3(0.,0.,uT*.14))*.5+.5;
  float f2=fb(q*.7-w*.8+vec3(3.,uT*.1,1.))*.5+.5;
  float on=clamp(uSpeak+uThink*.55+uHear*.6,0.,1.);
  vec3 deep=uTint*mix(.2,.72,uLight);vec3 mid=uTint*.92;vec3 hi=mix(uTint,vec3(1.),.8);
  vec3 col=mix(deep,mid,smoothstep(.22,.7,f));
  col=mix(col,uDrift*.8,.6*smoothstep(.5,.85,f2));
  col=mix(col,hi,smoothstep(.58,.98,f+.2*en)*(.55+.45*on));
  col=mix(mix(vec3(dot(col,vec3(.3,.59,.11))),col,.6),col,on);
  float lit=clamp(dot(p,normalize(vec3(-.4,.75,.5))),0.,1.);col*=.72+.4*lit;
  float fr=pow(1.-z,3.2);
  col=mix(col,col*.55,smoothstep(.75,.1,z)*.55*(1.-uLight));
  col+=hi*fr*.3*smoothstep(-.3,.9,p.y);
  vec3 hv=normalize(normalize(vec3(-.45,.75,.6))+vec3(0.,0.,1.));
  col+=vec3(1.)*pow(clamp(dot(p,hv),0.,1.),24.)*.16;
  float band=uThink*smoothstep(.45,0.,abs(dot(q,normalize(vec3(sin(uT*1.9),.3,cos(uT*1.9))))));
  col+=hi*band*.22;
  // A grain too fine to see, so the gradients don't band.
  col+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/64.;
  gl_FragColor=vec4(clamp(col,0.,1.)*mask+uTint*glow,mask+glow);
}`;

export const ORB_UNIFORMS = ['uT', 'uSpin', 'uLevel', 'uHear', 'uSpeak', 'uThink', 'uLight', 'uPx', 'uTint', 'uDrift'] as const;
export type OrbUniform = (typeof ORB_UNIFORMS)[number];

type Rgb = [number, number, number];

export type OrbInput = {
    mode: OrbMode;
    muted: boolean;
    /** How loud it is now, 0 to 1: the agent's voice while it speaks, else the mic. */
    level: number;
    tint: AgentTint;
    light: boolean;
    /** Reduced motion: it holds still and only its colour changes. */
    still: boolean;
};

/** Where the orb is between frames: each value eased toward what the input asks for. */
export type OrbState = {
    hear: number;
    speak: number;
    think: number;
    level: number;
    light: number;
    spin: number;
    clock: number;
    silk: Rgb | null;
    drift: Rgb | null;
    last: number | null;
};

/** A frame's uniforms, but for `uPx`, which is the surface's. */
export type OrbFrame = { uT: number; uSpin: number; uLevel: number; uHear: number; uSpeak: number; uThink: number; uLight: number; uTint: Rgb; uDrift: Rgb };

// The breath: how much of a voice it borrows, and one in and out every BREATH_S seconds.
const BREATH_SPEAK = 0.8;
const BREATH_S = 1.8;

/** The orb from the start, so a picture is the same whatever was drawn before it. */
export function orbBegin(): OrbState {
    'worklet';
    return { hear: 0, speak: 0, think: 0, level: 0, light: -1, spin: 0, clock: 0, silk: null, drift: null, last: null };
}

/** Eases `now` toward `input` for a frame at `ms`, and gives the frame's uniforms. */
export function orbStep(now: OrbState, ms: number, input: OrbInput): OrbFrame {
    'worklet';
    const s = ms / 1000;
    const dt = now.last === null ? 0.016 : Math.min(0.05, Math.max(0, s - now.last));
    now.last = s;
    const toward = (from: number, to: number, seconds: number) => from + (to - from) * (1 - Math.exp(-dt / seconds));
    // Connecting, it breathes: a slow swell and glow, as if it spoke softly, so the wait looks alive
    // rather than frozen (2026-12-07, Gagan: "pulsating … so that the user doesn't feel waiting").
    const connecting = input.mode === 'connecting';
    now.speak = toward(now.speak, input.mode === 'speaking' ? 1 : connecting ? BREATH_SPEAK : 0, 0.28);
    now.hear = toward(now.hear, input.mode === 'listening' && !input.muted ? 1 : 0, 0.28);
    now.think = toward(now.think, input.mode === 'thinking' ? 1 : 0, 0.28);
    const level = input.still || input.mode === 'idle' || input.mode === 'thinking' ? 0
        : connecting ? 0.15 + 0.65 * (0.5 - 0.5 * Math.cos((2 * Math.PI * s) / BREATH_S))
        : Math.min(1, Math.max(0, input.level));
    // Up at once with a voice, down slowly after it.
    now.level = toward(now.level, level, level > now.level ? 0.07 : 0.22);
    now.light = now.light < 0 ? (input.light ? 1 : 0) : toward(now.light, input.light ? 1 : 0, 0.2);
    if (!input.still) {
        now.spin += dt * (0.16 + 0.16 * now.speak + 0.45 * now.think);
        now.clock += dt * (0.8 + 0.5 * now.speak);
    }
    const silk = input.tint.silk;
    const drift = input.tint.drift;
    const prev = now.silk;
    const prevDrift = now.drift;
    now.silk = prev ? [toward(prev[0], silk[0], 0.25), toward(prev[1], silk[1], 0.25), toward(prev[2], silk[2], 0.25)] : [silk[0], silk[1], silk[2]];
    now.drift = prevDrift ? [toward(prevDrift[0], drift[0], 0.25), toward(prevDrift[1], drift[1], 0.25), toward(prevDrift[2], drift[2], 0.25)] : [drift[0], drift[1], drift[2]];
    // On a light ground the colour is taken down a little, or it washes out.
    const dim = 1 - 0.16 * now.light;
    const t = now.silk;
    const d = now.drift;
    return {
        uT: now.clock, uSpin: now.spin, uLevel: now.level, uHear: now.hear, uSpeak: now.speak, uThink: now.think, uLight: now.light,
        uTint: [t[0] * dim, t[1] * dim, t[2] * dim],
        uDrift: [d[0] * dim, d[1] * dim, d[2] * dim],
    };
}

export type OrbProgram = Record<OrbUniform, WebGLUniformLocation | null>;

/** Compiles the orb into `gl`, with one triangle over the whole surface; its uniforms' places. */
export function orbProgram(gl: WebGLRenderingContext): OrbProgram {
    'worklet';
    const program = gl.createProgram()!;
    const vertex = gl.createShader(gl.VERTEX_SHADER)!;
    gl.shaderSource(vertex, ORB_VERTEX);
    gl.compileShader(vertex);
    gl.attachShader(program, vertex);
    gl.deleteShader(vertex);
    const fragment = gl.createShader(gl.FRAGMENT_SHADER)!;
    gl.shaderSource(fragment, ORB_FRAGMENT);
    gl.compileShader(fragment);
    gl.attachShader(program, fragment);
    gl.deleteShader(fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'shader');
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const at = {} as OrbProgram;
    for (const name of ORB_UNIFORMS) at[name] = gl.getUniformLocation(program, name);
    return at;
}

/** Draws a frame `px` pixels square. */
export function orbDraw(gl: WebGLRenderingContext, at: OrbProgram, frame: OrbFrame, px: number): void {
    'worklet';
    gl.viewport(0, 0, px, px);
    gl.uniform1f(at.uT, frame.uT);
    gl.uniform1f(at.uSpin, frame.uSpin);
    gl.uniform1f(at.uLevel, frame.uLevel);
    gl.uniform1f(at.uHear, frame.uHear);
    gl.uniform1f(at.uSpeak, frame.uSpeak);
    gl.uniform1f(at.uThink, frame.uThink);
    gl.uniform1f(at.uLight, frame.uLight);
    gl.uniform1f(at.uPx, px);
    gl.uniform3f(at.uTint, frame.uTint[0], frame.uTint[1], frame.uTint[2]);
    gl.uniform3f(at.uDrift, frame.uDrift[0], frame.uDrift[1], frame.uDrift[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
}
