import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileSpeechMarkup } from '../src/shared/speechTags'
import { toSpeechText } from '../src/main/tts/speechText'
import {
  analyzeSilenceBreakpoints,
  checkAudioQuality,
  detectSilenceBreakpoints,
  nextBreakpointAfter
} from '../src/main/audio/breakpoints'
import { RealtimeVoiceDsp, generateNaturalInhalePcm } from '../src/main/audio/realtimePolish'
import { ensureAmbiencePresetFile } from '../src/main/audio/ambiencePresets'
import {
  computeEnergyArcRate,
  computeTurnCadenceMs,
  shouldPrependInhale
} from '../src/main/audio/prosodyArc'
import { AudioPipeline } from '../src/main/audio/AudioPipeline'
import { formatOralityHint, lintOralRealism } from '../src/main/agent/oralityLinter'
import { inspectCloneSample } from '../src/main/audio/sampleAudio'
import { buildPolishFilter, polishTtsAudio } from '../src/main/audio/voicePolish'
import { buildVolcano3Payload, isVolcano3Model, sanitizeAcousticInstruction } from '../src/main/tts/ttsAdapters'
import { listTtsProviders } from '../src/main/providers/registry'
import { volcanoTtsProvider } from '../src/main/providers/tts/volcano'
import { voiceDisplayName } from '../src/main/tts/voiceRef'
import { voiceDisplayName as rendererVoiceDisplayName } from '../src/renderer/src/lib/voice'
import { getFfmpegPath } from '../src/main/live/stream/ffmpeg/bin'

let passed = 0
let failed = 0

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (err) {
    failed++
    console.error(`  ✗ ${name}:`, err instanceof Error ? err.message : String(err))
  }
}

async function main(): Promise<void> {
  console.log('— 双重真人感全链路单元自检 —')

  await test('火山 volcano-cot 与百炼 bailian-brackets：防清音耳语机械音保护 + 零未闭合标签污染', () => {
    const src = '你看啊<pause>600</pause><cot text=压低声音>这款今天真划算</cot>，不是挂名的那种<fx>轻笑</fx>'
    const vol = compileSpeechMarkup(src, 'volcano-cot')
    assert.ok(vol.includes('<cot text="贴近麦克风放缓加重实声说">这款今天真划算</cot>'), `火山未净化压低声音：${vol}`)
    assert.ok(!vol.includes('<pause>'), `不应残留 <pause>：${vol}`)

    const bl = compileSpeechMarkup(src, 'bailian-brackets')
    assert.ok(!bl.includes('[whispers]') && !bl.includes('[whispering]'), `百炼不应注入未闭合 [whispers]：${bl}`)
    assert.ok(bl.includes('[giggles]'), `百炼应保留单点拟声 [giggles]：${bl}`)

    assert.ok(!sanitizeAcousticInstruction('前半句干脆，中间压低声音说悄悄话').includes('悄悄话'))
  })

  await test('MiniMax：编译为原生 <#x#> 停顿与 (chuckle)/(breath)/(emm)/(lip-smacking) 副语言标签', () => {
    const src =
      '<fx>啧声</fx>咱们算笔账<pause>600</pause><fx>轻笑</fx><fx>犹豫</fx>其实真不贵<fx>吸气</fx>'
    const out = compileSpeechMarkup(src, 'minimax')
    assert.ok(out.includes('<#0.60#>'), `缺少 <#0.60#>：${out}`)
    assert.ok(out.includes('(lip-smacking)'), `缺少 (lip-smacking)：${out}`)
    assert.ok(out.includes('(chuckle)') || out.includes('(laughs)'), `缺少笑声标签：${out}`)
    assert.ok(out.includes('(emm)'), `缺少 (emm)：${out}`)
    assert.ok(out.includes('(breath)'), `缺少 (breath)：${out}`)
  })

  await test('Fish Audio：编译为原生 [pause]/[sigh]/[laugh] 方括号标签', () => {
    const src = '说实话<pause>700</pause><fx>叹气</fx>我也踩过坑<fx>大笑</fx>'
    const out = compileSpeechMarkup(src, 'fish')
    assert.ok(out.includes('[pause]'), `缺少 [pause]：${out}`)
    assert.ok(out.includes('[sigh]'), `缺少 [sigh]：${out}`)
    assert.ok(out.includes('[laugh]'), `缺少 [laugh]：${out}`)
  })

  await test('ElevenLabs v3 / SSML：分别编译 [pause]/[chuckles] 与 <break time=... />', () => {
    const src = 'Hey<pause>800</pause><fx>轻笑</fx>look at this'
    const v3 = compileSpeechMarkup(src, 'elevenlabs-v3')
    const ssml = compileSpeechMarkup(src, 'elevenlabs-ssml')
    assert.ok(v3.includes('[pause]') && v3.includes('[chuckles]'), `v3 输出异常：${v3}`)
    assert.ok(ssml.includes('<break time="0.8s" />'), `ssml 输出异常：${ssml}`)
  })

  await test('火山 Seed-TTS 3.0（volcano-v3）与复合音色解析：行内标签去重、3.0 协议载荷与目录音色名还原', () => {
    assert.equal(isVolcano3Model('doubao-seed-tts-3.0'), true)
    assert.equal(isVolcano3Model('seed-icl-3.0'), true)
    assert.equal(isVolcano3Model('seed-tts-2.0'), false)

    const v3Src =
      '<fx>笑声</fx>哈哈哈今天这副纯钛眼镜太轻了<pause>600</pause><cot text=压低声音>戴一整天都不压鼻梁</cot><cot text=热情兴奋>喜欢的赶紧拍</cot>'
    const v3Out = compileSpeechMarkup(v3Src, 'volcano-v3')
    assert.ok(v3Out.includes('[laughs]'), `缺少 [laughs]：${v3Out}`)
    assert.ok(!v3Out.includes('哈哈哈'), `未剥除紧邻重复拟声词：${v3Out}`)
    assert.ok(!v3Out.includes('[whispering]'), `非 ASMR 不应切入清音 [whispering]：${v3Out}`)
    assert.ok(v3Out.includes('[excited] 喜欢的赶紧拍'), `段尾情绪标签未编译：${v3Out}`)

    const v3Spec = volcanoTtsProvider.models.find((m) => m.id === 'seed-icl-3.0')!
    const payload = buildVolcano3Payload(
      v3Out,
      {
        provider: 'volcano',
        connection: {
          id: 'tts-vol3',
          providerId: 'volcano',
          name: '火山',
          params: { apiKey: 'k' },
          models: [{ id: 'seed-icl-3.0', params: {} }],
          realtime: true,
          createdAt: 1,
          updatedAt: 1
        },
        modelId: 'seed-icl-3.0',
        model: v3Spec,
        voice: 'anchor12345678',
        isClone: true,
        params: {
          language_code: 'th',
          rate: 1.08,
          volume: 1.0,
          pitch: 1,
          instruction: '干练自然',
          similarity_boost: 'true',
          dialect_boost: 'false',
          bit_rate: '160000'
        }
      },
      { format: 'ogg_opus', sampleRate: 24000, sectionId: 'sec-001' }
    )
    assert.equal(payload.model_id, 'doubao-seed-tts-3.0')
    assert.equal(payload.language_code, 'th')
    assert.equal(payload.session_id, 'sec-001')
    const outFmt = payload.output_format as Record<string, unknown>
    assert.equal(outFmt.format, 'ogg_opus')
    assert.equal(outFmt.sample_rate, 48000, 'ogg_opus 必须固定 48000Hz')
    const vs = payload.voice_settings as Record<string, unknown>
    assert.equal(vs.similarity_boost, true)
    assert.deepEqual(vs.instructions, ['干练自然'])

    const mockStorage = { listVoices: () => [] } as never
    assert.equal(voiceDisplayName(mockStorage, 'tts-abc::qwen3-tts-flash::Serena'), '苏瑶')
    assert.equal(
      voiceDisplayName(mockStorage, 'tts-vol::doubao-seed-tts-3.0::multi_female_tuanzi_v3_uranus_bigtts'),
      '团子 3.0'
    )
    assert.equal(
      rendererVoiceDisplayName([], listTtsProviders(), 'tts-abc::qwen3-tts-flash::Serena'),
      '苏瑶'
    )
  })

  await test('口语归一 speechText：65团100、单位与书面分号/冒号软化', () => {
    const out = toSpeechText('今天65团100；续航300km：非常划算', { '3系': '三系' })
    assert.ok(out.includes('六十五团一百') || out.includes('65团100') === false, `团购价未口语化：${out}`)
    assert.ok(out.includes('公里'), `km 未转公里：${out}`)
    assert.ok(!out.includes('；') && !out.includes('：'), `书面分号/冒号未软化：${out}`)
  })

  await test('气口断点前瞻 nextBreakpointAfter：精准命中窗口并忽略过近/过远点', () => {
    const pts = [1.2, 3.8, 7.5, 11.2]
    assert.equal(nextBreakpointAfter(pts, 1.15, 4.2, 0.15), 3.8)
    assert.equal(nextBreakpointAfter(pts, 3.0, 4.2, 0.15), 3.8)
    assert.equal(nextBreakpointAfter(pts, 8.0, 2.5, 0.15), null)
  })

  // 生成一段真实带气口停顿的合成测试音频（2s 声音 + 0.5s 静音 + 2s 声音）跑真实 FFmpeg 全链验证
  const workDir = mkdtempSync(join(tmpdir(), 'yuncast-realism-'))
  try {
    const rawWav = join(workDir, 'test-raw.wav')
    const gen = spawnSync(
      getFfmpegPath(),
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2.0:sample_rate=24000',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=24000:cl=mono:d=0.5',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=330:duration=2.0:sample_rate=24000',
        '-filter_complex',
        '[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]',
        '-map',
        '[a]',
        rawWav
      ],
      { encoding: 'utf8' }
    )
    assert.equal(gen.status, 0, `生成测试音频失败：${gen.stderr}`)

    await test('FFmpeg 实机母带处理：live_mic / podcast / raw 三档全部零报错输出', async () => {
      for (const profile of ['live_mic', 'podcast', 'raw'] as const) {
        const outMp3 = join(workDir, `out-${profile}.mp3`)
        const ok = await polishTtsAudio(rawWav, outMp3, 'mp3', 24000, undefined, profile)
        assert.equal(ok, true, `${profile} 母带处理失败`)
        assert.ok(statSync(outMp3).size > 2000, `${profile} 输出文件过小`)
      }
    })

    await test('FFmpeg 实机气口检测：准确抓出 2.0s~2.5s 句间气口中点 (~2.25s)', async () => {
      const bps = await detectSilenceBreakpoints(rawWav)
      assert.ok(bps.length >= 1, `未检出任何气口：${JSON.stringify(bps)}`)
      assert.ok(Math.abs(bps[0] - 2.25) < 0.2, `气口中点偏差过大：${bps[0]}`)
    })

    await test('FFmpeg 实机语速质检：正常中文语速通过，鬼畜拖腔被拦截', async () => {
      const normalText = '家人们今天这个价格真的太香了，到手直接省两百多' // 22 字 / 4s ≈ 5.5 字/秒
      const okRes = await checkAudioQuality(rawWav, normalText)
      assert.equal(okRes.ok, true, `正常语速被误报：${JSON.stringify(okRes)}`)

      const superFastText = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十' // 40 字 / 4s = 10 字/秒
      const badRes = await checkAudioQuality(rawWav, superFastText)
      assert.equal(badRes.ok, false, `异常超快语速未被拦截：${JSON.stringify(badRes)}`)
    })

    await test('FFmpeg 实机样本质检 inspectCloneSample：准确识别过短样本并给出提醒', async () => {
      const qc = await inspectCloneSample(rawWav)
      assert.equal(qc.ok, true)
      assert.ok(qc.durationSec >= 4.2 && qc.durationSec <= 4.8, `时长异常：${qc.durationSec}`)
      assert.ok(qc.warnings.some((w) => w.includes('有效人声')), `未提示有效人声不足 5 秒：${JSON.stringify(qc)}`)
    })

    await test('气口时长联合分析 analyzeSilenceBreakpoints：同时精准返回总时长与气口表', async () => {
      const info = await analyzeSilenceBreakpoints(rawWav)
      assert.ok(info.durationSec >= 4.3 && info.durationSec <= 4.7, `durationSec 异常：${info.durationSec}`)
      assert.ok(info.breakpoints.length >= 1, '缺少气口断点')
    })

    await test('实时流式声学精修 RealtimeVoiceDsp：弱音自动抬升对齐、爆音安全软限幅不削波', () => {
      const dsp = new RealtimeVoiceDsp('live_mic')
      // 构造 400ms 偏弱 440Hz 正弦波（峰值 ~0.04 ≈ -28dBFS）
      const samples = Math.floor(48000 * 0.4)
      const quietBuf = Buffer.alloc(samples * 2)
      for (let i = 0; i < samples; i++) {
        quietBuf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 1300), i * 2)
      }
      const polishedQuiet = dsp.process(quietBuf)
      // 取后半段稳态峰值，验证已被平滑推高
      let tailPeak = 0
      for (let i = Math.floor(samples * 0.6); i < samples; i++) {
        tailPeak = Math.max(tailPeak, Math.abs(polishedQuiet.readInt16LE(i * 2)))
      }
      assert.ok(tailPeak > 1650, `弱流式人声未被有效抬升：tailPeak=${tailPeak}`)

      // 构造满幅过载信号（±32700），验证软限幅器严格压在 0.90 满度以内绝不炸麦
      const hotDsp = new RealtimeVoiceDsp('live_mic')
      const hotBuf = Buffer.alloc(4800 * 2)
      for (let i = 0; i < 4800; i++) {
        hotBuf.writeInt16LE(i % 2 === 0 ? 32700 : -32700, i * 2)
      }
      const limited = hotDsp.process(hotBuf)
      let maxSample = 0
      for (let i = 0; i < 4800; i++) {
        maxSample = Math.max(maxSample, Math.abs(limited.readInt16LE(i * 2)))
      }
      assert.ok(maxSample <= 31200, `软限幅未生效，峰值过高：${maxSample}`)
      const filter = buildPolishFilter('live_mic', 1.2)
      assert.ok(!filter.includes('lowpass=f=11500') && !filter.includes('aecho='), `不应砍 11.5kHz 低通或加梳状回声：${filter}`)
      const kept = sanitizeAcousticInstruction('热情兴奋地分享，重点处适当放慢')
      assert.ok(!kept.includes('语速平稳自然') && kept.includes('放慢'), `不应阉割演法节奏或强塞匀速紧箍咒：${kept}`)
    })

    await test('自然微吸气起音 generateNaturalInhalePcm & shouldPrependInhale：包络克制且声门留白干净', () => {
      const inhale = generateNaturalInhalePcm({ breathMs: 90, gapMs: 20, peakDb: -30.5, seed: 42 })
      const totalSamples = inhale.length / 2
      assert.equal(totalSamples, Math.round(48000 * 0.11))
      let peak = 0
      for (let i = 0; i < totalSamples; i++) {
        peak = Math.max(peak, Math.abs(inhale.readInt16LE(i * 2)))
      }
      // -30.5 dBFS ≈ 976（32767 满度）
      assert.ok(peak >= 700 && peak <= 1300, `吸气峰值超出舒适微感知区：${peak}`)
      // 末尾 20ms 声门闭合区必须归零静音
      assert.equal(inhale.readInt16LE((totalSamples - 5) * 2), 0)

      assert.equal(shouldPrependInhale('短句哈。', false, 0), false)
      assert.equal(shouldPrependInhale('<fx>吸气</fx>今天给大家看个真正压箱底的好东西，我自己用了大半年都没舍得换。', false, 0), false)
      assert.equal(shouldPrependInhale('今天给大家看个真正压箱底的好东西，我自己家里连续用了大半年都没舍得换掉。', false, 0), true)
      assert.equal(shouldPrependInhale('今天给大家看个真正压箱底的好东西，我自己家里连续用了大半年都没舍得换掉。', false, 2.5), false)
    })

    await test('原生声码器语速守恒与标点语义呼吸 prosodyArc：默认死守 1.0x 原速，设问留白显著长于顺承句', () => {
      assert.equal(computeEnergyArcRate({ id: 'ut-1001', bitType: 'story' }), undefined, '未显式指定时应保持模型 1.0x 原生采样甜点')
      assert.equal(computeEnergyArcRate({ id: 'ut-1001', bitType: 'cta', explicitRate: 1.02 }), 1.02)

      const fixedRand = () => 0.5
      const qPause = computeTurnCadenceMs({ text: '你想想这笔账划算不划算？', speakerSwitched: false, lane: 'normal', rand: fixedRand })
      const cPause = computeTurnCadenceMs({ text: '咱们先看它外面的这层面料，', speakerSwitched: false, lane: 'normal', rand: fixedRand })
      const overlapPause = computeTurnCadenceMs({ text: '确实是这样。', speakerSwitched: true, lane: 'normal', tailOverlapped: true, rand: fixedRand })
      assert.ok(qPause > cPause + 250, `设问留白(${qPause}ms)未明显大于逗号顺承(${cPause}ms)`)
      assert.equal(overlapPause, 0, '句尾已交叠抢话时本轮不应再有正停顿')
    })

    await test('AudioPipeline 四轨混音：句尾 130ms 抢话交叠移交 + 35ms 气口余弦淡出不硬切渲染层', async () => {
      const stereoFrames: Buffer[] = []
      const endEvents: Array<{ itemId?: string; stopped?: boolean }> = []
      const pipe = new AudioPipeline({
        feedStream: (stereo) => stereoFrames.push(stereo),
        setStreamBgm: async () => undefined,
        sendPcm: () => undefined,
        sendLevel: () => undefined,
        sendEnd: (payload) => endEvents.push(payload)
      })
      try {
        // 1) 测试双人句尾交叠移交（200ms 流式音频，设 140ms 尾音交叠）
        const s1 = pipe.beginStream('turn-host', { slot: 'main', pan: -0.15 })
        pipe.setMainTailOverlap(140)
        const buf200ms = Buffer.alloc(Math.floor(48000 * 0.2) * 2, 0x10)
        s1.push(buf200ms, 48000)
        s1.end()
        const res1 = await s1.done
        assert.equal(res1.ok, true)
        assert.equal(pipe.consumeTailHandoff('turn-host'), true, '主讲句尾应自动移交 overlap 槽')
        assert.ok(stereoFrames.length > 0, '应产出立体声推流帧')

        // 2) 测试气口余弦柔淡出：返回 stopped=true 供 PlaybackLoop 重入队，但 sendEnd 不带硬切标记
        const s2 = pipe.beginStream('turn-yield', { slot: 'main', pan: 0.15 })
        s2.push(Buffer.alloc(48000 * 2, 0x12), 48000)
        await s2.started
        pipe.fadeOutSlot('main', 35)
        const res2 = await s2.done
        assert.equal(res2.stopped, true)
        const endEvt = endEvents.find((e) => e.itemId === 'turn-yield')
        assert.ok(endEvt && endEvt.stopped === undefined, `气口柔淡出不应触发渲染层硬切：${JSON.stringify(endEvt)}`)
      } finally {
        pipe.dispose()
      }
    })

    await test('写稿去播音腔嗅探器 oralityLinter：精准拦截公文套话与超长憋气句，放行真人口语', () => {
      const stiff =
        '综上所述，这款冲锋衣不仅具有极其出色的防风防水性能而且在日常通勤场景下也能全方位满足大家的穿搭需求；值得注意的是它的价格极具性价比。'
      const bad = lintOralRealism(stiff, 'Chinese')
      assert.ok(bad.issues.length >= 2, `未能识别明显书面播音腔：${JSON.stringify(bad)}`)
      assert.ok(bad.longestClauseChars > 24, `超长分句统计错误：${bad.longestClauseChars}`)
      assert.ok(formatOralityHint([stiff], 'Chinese').includes('口语真人感提醒'))

      const natural =
        '这件外套我跟你说——刚拆快递那一下，我自己都愣了。摸着特别软，完全没有那种塑料摩擦的沙沙声，对吧？早高峰挤地铁淋点小雨，一抖就干。'
      const good = lintOralRealism(natural, 'Chinese')
      assert.equal(good.issues.length, 0, `自然口语被误报：${JSON.stringify(good)}`)

      const questionBombardment =
        '冬天出门戴个口罩，镜片上面那层白雾就没散过吧？走两步得停下来擦一下，对吧？<pause>400</pause>你想想，赶上班的时候哪有那功夫啊，就这么迷迷糊糊往地铁里走，是不是？'
      const qLint = lintOralRealism(questionBombardment, 'Chinese')
      assert.ok(
        qLint.issues.some((i) => i.includes('连发')),
        `未能识别三连反问轰炸：${JSON.stringify(qLint)}`
      )
    })

    await test('内置直播间实景声床发生器 ambiencePresets：三套 48kHz 无缝循环 WAV 秒级落盘且可被管线正常解码', () => {
      for (const id of ['showroom', 'commerce_groove', 'warm_studio'] as const) {
        const wav = ensureAmbiencePresetFile(workDir, id)
        const st = statSync(wav)
        // 16.0s * 48000 * 2 bytes + 44 header = 1,536,044 bytes
        assert.equal(st.size, 1536044, `${id} WAV 字节数异常：${st.size}`)
      }
    })
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
  if (failed > 0) process.exit(1)
}

void main()
