import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileSpeechMarkup } from '../src/shared/speechTags'
import { toSpeechText } from '../src/main/services/speechText'
import {
  checkAudioQuality,
  detectSilenceBreakpoints,
  nextBreakpointAfter
} from '../src/main/services/audio/breakpoints'
import { inspectCloneSample } from '../src/main/services/audio/sampleAudio'
import { polishTtsAudio } from '../src/main/services/audio/voicePolish'
import { getFfmpegPath } from '../src/main/services/stream/ffmpeg/bin'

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

  await test('火山 volcano-cot：保留原生 CoT 标签，停顿转为自然句读不拆句', () => {
    const src = '你看啊<pause>600</pause><cot text=压低声音>这款今天真划算</cot><fx>轻笑</fx>'
    const out = compileSpeechMarkup(src, 'volcano-cot')
    assert.ok(out.includes('<cot text=压低声音>这款今天真划算</cot>'), `实际输出：${out}`)
    assert.ok(!out.includes('<pause>'), `不应残留 <pause>：${out}`)
  })

  await test('MiniMax：编译为原生 <#x#> 停顿与 (chuckle)/(breath) 副语言标签', () => {
    const src = '咱们算笔账<pause>600</pause><fx>轻笑</fx>其实真不贵<fx>吸气</fx>'
    const out = compileSpeechMarkup(src, 'minimax')
    assert.ok(out.includes('<#0.60#>'), `缺少 <#0.60#>：${out}`)
    assert.ok(out.includes('(chuckle)') || out.includes('(laughs)'), `缺少笑声标签：${out}`)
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
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
  if (failed > 0) process.exit(1)
}

void main()
