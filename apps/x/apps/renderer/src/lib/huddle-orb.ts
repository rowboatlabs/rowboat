import type { CSSProperties } from 'react'
import { avatarIndex } from '@/lib/spaces-presentation'

// The huddle's orb (2026-12-01, the user on the design canvas: "the liquid
// one looks so good, we are gonna use that"): silk moving inside glass, drawn
// by one fragment shader. It takes the agent's own metal (TINTS), and everything
// it shows is eased, so a state change is never a jump.

export type OrbMode = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking'

type Rgb = readonly [number, number, number]
/** `silk`: the orb's colour, and the one that drifts through it. */
export type AgentTint = { silk: Rgb; drift: Rgb }

// The orb's own palette (2026-12-11, Gagan in rowboat: "more variety, premium
// metallic colours"): sixteen metals and jewel tones, so two agents rarely
// share one. Until then the orb borrowed the eight avatar hues, which repeated
// often. The shader's own light, tuned by eye: artwork, not the app's colours
// (2026-12-07, "consistent-ui" in rowboat). `drift` is a deeper tone of the same
// metal, so the silk reads as one material rather than two colours.
const TINTS: readonly AgentTint[] = [
    { silk: [0.95, 0.74, 0.32], drift: [0.78, 0.5, 0.18] },   // gold
    { silk: [0.93, 0.6, 0.55], drift: [0.78, 0.42, 0.48] },   // rose gold
    { silk: [0.9, 0.5, 0.3], drift: [0.68, 0.3, 0.2] },       // copper
    { silk: [0.94, 0.85, 0.68], drift: [0.76, 0.64, 0.48] },  // champagne
    { silk: [0.84, 0.87, 0.92], drift: [0.6, 0.67, 0.8] },    // platinum
    { silk: [0.5, 0.56, 0.64], drift: [0.32, 0.38, 0.5] },    // gunmetal
    { silk: [0.48, 0.66, 0.9], drift: [0.56, 0.5, 0.86] },    // titanium
    { silk: [0.24, 0.44, 0.94], drift: [0.36, 0.28, 0.82] },  // sapphire
    { silk: [0.2, 0.66, 0.76], drift: [0.16, 0.42, 0.66] },   // cobalt teal
    { silk: [0.22, 0.72, 0.5], drift: [0.1, 0.5, 0.44] },     // emerald
    { silk: [0.58, 0.78, 0.62], drift: [0.38, 0.6, 0.56] },   // jade
    { silk: [0.64, 0.44, 0.9], drift: [0.44, 0.3, 0.78] },    // amethyst
    { silk: [0.86, 0.22, 0.34], drift: [0.62, 0.12, 0.38] },  // ruby
    { silk: [0.76, 0.58, 0.34], drift: [0.56, 0.38, 0.22] },  // bronze
    { silk: [0.92, 0.5, 0.76], drift: [0.7, 0.36, 0.78] },    // orchid
    { silk: [0.46, 0.46, 0.52], drift: [0.58, 0.52, 0.66] },  // graphite
]

/** Which of the orb's metals is this agent's: its own hash, so it does not follow the avatar colour (2026-12-11). */
export function orbTintIndex(agentId: string): number {
    let hash = 0x811c9dc5
    for (let i = 0; i < agentId.length; i++) hash = Math.imul(hash ^ agentId.charCodeAt(i), 0x01000193)
    return (hash >>> 0) % TINTS.length
}

export const agentTint = (agentId: string): AgentTint => TINTS[orbTintIndex(agentId)]!

/** The agent's accent, for styles/huddle.css: its identity hue, which the theme sets for both appearances. */
export function huddleAccent(agentId: string): CSSProperties {
    const n = avatarIndex(agentId) + 1
    return { '--huddle-accent': `var(--identity-${n})`, '--huddle-accent-text': `var(--identity-${n}-ink)` } as CSSProperties
}

const VERTEX = 'attribute vec2 a;varying vec2 u;void main(){u=a;gl_Position=vec4(a,0.,1.);}'

// sn: 3D simplex noise (Ashima Arts, webgl-noise, MIT).
const FRAGMENT = `precision highp float;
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
}`

// The breath: how much of a voice it borrows, and one in and out every BREATH_S seconds.
const BREATH_SPEAK = 0.8
const BREATH_S = 1.8
const breath = (s: number) => 0.15 + 0.65 * (0.5 - 0.5 * Math.cos((2 * Math.PI * s) / BREATH_S))

const UNIFORMS = ['uT', 'uSpin', 'uLevel', 'uHear', 'uSpeak', 'uThink', 'uLight', 'uPx', 'uTint', 'uDrift'] as const

export type OrbInput = {
    mode: OrbMode
    muted: boolean
    /** How loud it is now, 0 to 1: the agent's voice while it speaks, else the mic. */
    level: number
    tint: AgentTint
    light: boolean
    /** Reduced motion: it holds still and only its colour changes. */
    still: boolean
    /** Pixels across; left out, the canvas's own size on screen. */
    size?: number
}

export class LiquidOrb {
    private gl: WebGLRenderingContext
    private at = {} as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>
    private now = { hear: 0, speak: 0, think: 0, level: 0, light: -1, spin: 0, clock: 0 }
    private silk: [number, number, number] | null = null
    private drift: [number, number, number] | null = null
    private last: number | null = null
    private canvas: HTMLCanvasElement

    /** Null where there is no WebGL; the caller shows the agent's face instead. */
    static on(canvas: HTMLCanvasElement): LiquidOrb | null {
        try {
            const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true })
            return gl ? new LiquidOrb(canvas, gl) : null
        } catch {
            return null
        }
    }

    private constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
        this.canvas = canvas
        this.gl = gl
        const program = gl.createProgram()!
        for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
            const shader = gl.createShader(type)!
            gl.shaderSource(shader, source)
            gl.compileShader(shader)
            gl.attachShader(program, shader)
            gl.deleteShader(shader)
        }
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'shader')
        gl.useProgram(program)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
        // One triangle over the whole canvas.
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
        const a = gl.getAttribLocation(program, 'a')
        gl.enableVertexAttribArray(a)
        gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0)
        for (const name of UNIFORMS) this.at[name] = gl.getUniformLocation(program, name)
    }

    /** Starts over, so a picture is the same whatever was drawn before it. */
    begin(): void {
        this.now = { hear: 0, speak: 0, think: 0, level: 0, light: -1, spin: 0, clock: 0 }
        this.silk = this.drift = this.last = null
    }

    /** Draws a frame at `ms`, eased from where it was. */
    frame(ms: number, input: OrbInput): void {
        const { gl, now } = this
        const s = ms / 1000
        const dt = this.last === null ? 0.016 : Math.min(0.05, Math.max(0, s - this.last))
        this.last = s
        const toward = (from: number, to: number, seconds: number) => from + (to - from) * (1 - Math.exp(-dt / seconds))
        // Connecting, it breathes: a slow swell and glow, as if it spoke softly, so the wait looks alive
        // rather than frozen (2026-12-07, Gagan: "pulsating … so that the user doesn't feel waiting").
        const connecting = input.mode === 'connecting'
        now.speak = toward(now.speak, input.mode === 'speaking' ? 1 : connecting ? BREATH_SPEAK : 0, 0.28)
        now.hear = toward(now.hear, input.mode === 'listening' && !input.muted ? 1 : 0, 0.28)
        now.think = toward(now.think, input.mode === 'thinking' ? 1 : 0, 0.28)
        const level = input.still || input.mode === 'idle' || input.mode === 'thinking' ? 0
            : connecting ? breath(s)
            : Math.min(1, Math.max(0, input.level))
        // Up at once with a voice, down slowly after it.
        now.level = toward(now.level, level, level > now.level ? 0.07 : 0.22)
        now.light = now.light < 0 ? (input.light ? 1 : 0) : toward(now.light, input.light ? 1 : 0, 0.2)
        if (!input.still) {
            now.spin += dt * (0.16 + 0.16 * now.speak + 0.45 * now.think)
            now.clock += dt * (0.8 + 0.5 * now.speak)
        }
        const mixTo = (from: [number, number, number] | null, to: Rgb): [number, number, number] =>
            from ? [toward(from[0], to[0], 0.25), toward(from[1], to[1], 0.25), toward(from[2], to[2], 0.25)] : [...to]
        this.silk = mixTo(this.silk, input.tint.silk)
        this.drift = mixTo(this.drift, input.tint.drift)

        const scale = Math.min(2, window.devicePixelRatio || 1)
        const size = input.size ?? Math.round(this.canvas.clientWidth * scale)
        if (size <= 0) return
        if (this.canvas.width !== size || this.canvas.height !== size) {
            this.canvas.width = size
            this.canvas.height = size
        }
        gl.viewport(0, 0, size, size)
        const one = (name: (typeof UNIFORMS)[number], value: number) => gl.uniform1f(this.at[name], value)
        one('uT', now.clock)
        one('uSpin', now.spin)
        one('uLevel', now.level)
        one('uHear', now.hear)
        one('uSpeak', now.speak)
        one('uThink', now.think)
        one('uLight', now.light)
        one('uPx', size)
        // On a light ground the colour is taken down a little, or it washes out.
        const dim = 1 - 0.16 * now.light
        gl.uniform3f(this.at.uTint, this.silk[0] * dim, this.silk[1] * dim, this.silk[2] * dim)
        gl.uniform3f(this.at.uDrift, this.drift[0] * dim, this.drift[1] * dim, this.drift[2] * dim)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
}

const PICTURE_PX = 192
const pictures = new Map<string, string | null>()
let easel: { canvas: HTMLCanvasElement; orb: LiquidOrb | null } | null = null

/**
 * A picture of an agent's orb, for places that only name it. One canvas draws
 * them all, since a browser allows few WebGL contexts and a stream can hold
 * many (2026-12-01). Null where there is no WebGL.
 */
export function orbPicture(agentId: string, light: boolean): string | null {
    const key = `${orbTintIndex(agentId)}:${light}`
    const known = pictures.get(key)
    if (known !== undefined) return known
    if (!easel) {
        const canvas = document.createElement('canvas')
        easel = { canvas, orb: LiquidOrb.on(canvas) }
    }
    const { canvas, orb } = easel
    let picture: string | null = null
    if (orb) {
        orb.begin()
        for (let i = 0; i < 90; i++) orb.frame(i * 16, { mode: 'listening', muted: false, level: 0, tint: agentTint(agentId), light, still: false, size: PICTURE_PX })
        picture = canvas.toDataURL('image/png')
    }
    pictures.set(key, picture)
    return picture
}
