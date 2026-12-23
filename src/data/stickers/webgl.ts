import type { Backend, Layer } from './u2netp';

// Four features per texel. Tile channels across at most 8 columns (max width 2560).
const vertex = `#version 300 es
void main() {
	gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
}`;
const fragment = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D a,b,w,t3,t4,t5;
uniform int n,m,channels,d,radius,operation,relu;
out vec4 value;
ivec2 tile(int group, int size) { return ivec2(group%8, group/8)*size; }
vec4 readAt(ivec2 p,int g) { return texelFetch(a,clamp(p,ivec2(0),ivec2(m-1))+tile(g,m),0); }
void main() {
	ivec2 coord = ivec2(gl_FragCoord.xy), p = coord%n;
	int g = coord.x/n + (coord.y/n)*8;
	if (operation==0) {
		int stride = (channels+3)/4;
		vec4 sum = texelFetch(b,ivec2(g,0),0);
		for (int y=-radius; y<=radius; ++y) for (int x=-radius; x<=radius; ++x) {
			ivec2 q=p+ivec2(x,y)*d;
			if (min(q.x,q.y)<0 || max(q.x,q.y)>=m) continue;
			int row=((y+radius)*3+x+radius)*stride*4;
			for (int i=0;i<stride;++i) {
				vec4 v=texelFetch(a,q+tile(i,m),0);
				sum+=v.x*texelFetch(w,ivec2(g,row),0)+v.y*texelFetch(w,ivec2(g,row+1),0)
					+v.z*texelFetch(w,ivec2(g,row+2),0)+v.w*texelFetch(w,ivec2(g,row+3),0);
				row+=4;
			}
		}
		value=relu==1 ? max(sum,vec4(0.)) : sum;
	} else if (operation==1) {
		p*=2;
		value=max(max(readAt(p,g),readAt(p+ivec2(1,0),g)),max(readAt(p+ivec2(0,1),g),readAt(p+1,g)));
	} else if (operation==2) {
		vec2 s=(vec2(p)+.5)*float(m)/float(n)-.5, f=fract(s);
		p=ivec2(floor(s));
		value=mix(mix(readAt(p,g),readAt(p+ivec2(1,0),g),f.x),
			mix(readAt(p+ivec2(0,1),g),readAt(p+1,g),f.x),f.y);
	} else if (operation==3) {
		if (channels==1) value=g==0 ? vec4(texelFetch(a,p,0).x,texelFetch(b,p,0).x,texelFetch(w,p,0).x,texelFetch(t3,p,0).x)
			: vec4(texelFetch(t4,p,0).x,texelFetch(t5,p,0).x,0.,0.);
		else value=g<channels/4 ? readAt(p,g) : texelFetch(b,p+tile(g-channels/4,n),0);
	} else if (operation==4) value=texelFetch(a,coord,0)+texelFetch(b,coord,0);
	else value=1./(1.+exp(-texelFetch(a,coord,0)));
}`;

export function webglBackend(gl: WebGL2RenderingContext): Backend<WebGLTexture> {
	if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Float textures unavailable');
	const program = gl.createProgram(), framebuffer = gl.createFramebuffer();
	const textures = new Set<WebGLTexture>();
	function dispose() {
		for (const t of textures) gl.deleteTexture(t);
		gl.deleteProgram(program); gl.deleteFramebuffer(framebuffer);
	}
	for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
		const shader = gl.createShader(kind)!;
		gl.shaderSource(shader, source); gl.compileShader(shader);
		gl.attachShader(program, shader); gl.deleteShader(shader);
	}
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		const reason = gl.getProgramInfoLog(program); dispose(); throw new Error(reason ?? 'Shader failed');
	}
	gl.useProgram(program);
	gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
	const set = (key: string, v: number) => gl.uniform1i(gl.getUniformLocation(program, key), v);
	const samplers = ['a', 'b', 'w', 't3', 't4', 't5'];
	samplers.forEach((key, i) => set(key, i));
	function texture(width: number, height: number, data: Float32Array | null) {
		const t = gl.createTexture();
		textures.add(t); gl.bindTexture(gl.TEXTURE_2D, t);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
		return t;
	}
	function free(t: WebGLTexture) { gl.deleteTexture(t); textures.delete(t); }
	return {
		dispose, free,
		compute(l: Layer, args, input) {
			const { n, c } = l, groups = Math.ceil(c / 4);
			if (l.op === 'Placeholder') {
				const rgba = new Float32Array(n * n * 4);
				for (let i = 0; i < input.length; i++) rgba[i + Math.floor(i / 3)] = input[i]!;
				return texture(n, n, rgba);
			}
			const width = n * Math.min(8, groups), height = n * Math.ceil(groups / 8);
			const result = texture(width, height, null), channels = l.inputs[0]!.c;
			gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, result, 0);
			gl.viewport(0, 0, width, height);
			set('operation', ['Conv2D', 'MaxPool', 'ResizeBilinear', 'ConcatV2', 'AddV2', 'Sigmoid'].indexOf(l.op));
			set('n', n); set('m', l.inputs[0]!.n); set('channels', channels);
			if (l.kernel) {
				const area = l.kernel.length / (c * channels), aligned = Math.ceil(channels / 4) * 4;
				const weights = new Float32Array(area * aligned * groups * 4), bias = new Float32Array(groups * 4);
				if (weights.length === l.kernel.length) weights.set(l.kernel);
				else for (let k = 0; k < area; k++) for (let i = 0; i < channels; i++) for (let j = 0; j < c; j++) {
					weights[(k * aligned + i) * groups * 4 + j] = l.kernel[(k * channels + i) * c + j]!;
				}
				bias.set(l.bias!);
				args.push(texture(groups, 1, bias), texture(groups, area * aligned, weights));
				set('radius', area === 1 ? 0 : 1); set('d', l.dilation!); set('relu', l.relu ? 1 : 0);
			}
			for (let i = 0; i < samplers.length; i++) {
				gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, args[i] ?? args[0]!);
			}
			gl.drawArrays(gl.TRIANGLES, 0, 3);
			if (l.kernel) { free(args[1]!); free(args[2]!); }
			return result;
		},
		output() {
			const pixels = new Float32Array(320 * 320 * 4);
			gl.readPixels(0, 0, 320, 320, gl.RGBA, gl.FLOAT, pixels);
			if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) throw new Error('WebGL inference failed');
			return Float32Array.from({ length: 320 * 320 }, (_, i) => pixels[i * 4]!);
		},
	};
}
