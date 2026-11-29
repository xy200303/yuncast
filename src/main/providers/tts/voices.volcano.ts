import type { VoiceGroup } from '../../../shared/types'

type Row = [id: string, name: string, desc?: string]
const g = (label: string, rows: Row[]): VoiceGroup => ({ label, voices: rows.map(([id, name, desc]) => ({ id, name, ...(desc ? { desc } : {}) })) })

export const seedTts3Voices: VoiceGroup[] = [
  g("通用场景", [
    ["multi_female_tuanzi_v3_uranus_bigtts", "团子 3.0", "中文 · 支持 100+ 语种跨语种合成、指令遵循与行内情感标签"],
    ["multi_male_taocheng_v3_uranus_bigtts", "小天 3.0", "中文 · 支持 100+ 语种跨语种合成、指令遵循与行内情感标签"],
    ["multi_male_m191_v3_uranus_bigtts", "云舟 3.0", "中文 · 支持 100+ 语种跨语种合成、指令遵循与行内情感标签"],
    ["multi_female_zhixingnv_v3_uranus_bigtts", "知性女声 3.0", "中文"],
    ["multi_female_xinlingjitang_v3_uranus_bigtts", "心灵鸡汤 3.0", "中文"],
    ["multi_female_wenrouxiaoya_v3_uranus_bigtts", "温柔小雅 3.0", "中文"],
    ["multi_male_youyoujunzi_v3_uranus_bigtts", "悠悠君子 3.0", "中文 · 豆包同款"],
    ["multi_female_wenroushunv_v3_uranus_bigtts", "温柔淑女 3.0", "中文 · 豆包/剪映同款"],
    ["multi_male_yangguangqingnian_v3_uranus_bigtts", "阳光青年 3.0", "中文"],
    ["multi_male_jamie_v3_uranus_bigtts", "Jamie 3.0", "美式英语"]
  ]),
  g("客服与营销", [
    ["multi_female_kefunvsheng_v3_uranus_bigtts", "暖阳女声 3.0", "中文"],
    ["multi_female_huoliyingxiao_nv_v3_uranus_bigtts", "活力小满 3.0", "中文"],
    ["multi_female_wenroucuishou_lingling_v3_uranus_bigtts", "外呼凌凌 3.0", "中文"],
    ["multi_female_jietingkefu_wanjun_v3_uranus_bigtts", "客服婉君 3.0", "中文"],
    ["multi_female_yingxiaokefu_xiaonan_v3_uranus_bigtts", "营销小楠 3.0", "中文"],
    ["multi_female_sarah_v3_uranus_bigtts", "Sarah 3.0", "美式英语"],
    ["multi_female_wenrouzhishijieshuonv_v3_uranus_bigtts", "Megan 3.0", "美式英语"],
    ["multi_female_scarlet_p1_v3_uranus_bigtts", "Scarlet 3.0", "美式英语"],
    ["multi_female_lana_del_rey_parky_s_p1_v3_uranus_bigtts", "Ivy 3.0", "美式英语"],
    ["multi_female_jenny_v3_uranus_bigtts", "Jenny 3.0", "美式英语"]
  ]),
  g("视频配音", [
    ["multi_female_tvbnv_v3_uranus_bigtts", "TVB女声 3.0", "中文 · 抖音/剪映同款"],
    ["multi_male_yizhipiannan_v3_uranus_bigtts", "译制片男 3.0", "中文 · 抖音/剪映同款"],
    ["multi_female_qiaopinv_v3_uranus_bigtts", "俏皮女声 3.0", "中文"],
    ["multi_male_sunwukong_v3_uranus_bigtts", "猴哥 3.0", "中文 · 抖音同款"],
    ["multi_female_peiqi_v3_uranus_bigtts", "佩奇猪 3.0", "中文 · 抖音/剪映同款"],
    ["multi_male_ruyayichen_v3_uranus_bigtts", "儒雅逸辰 3.0", "中文"],
    ["multi_female_mizai_v3_uranus_bigtts", "黑猫侦探社咪仔 3.0", "中文 · 抖音/剪映同款"],
    ["multi_male_liangsangmengzai_v3_uranus_bigtts", "亮嗓萌仔 3.0", "中文"],
    ["multi_female_liuchangnv_v3_uranus_bigtts", "流畅女声 3.0", "中文"],
    ["multi_male_lanyinmianbao_v3_uranus_bigtts", "懒音绵宝 3.0", "中文"]
  ]),
  g("陪聊与自然对话", [
    ["multi_female_chunribu_v3_uranus_bigtts", "春日部姐姐 3.0", "中文 · 剪映同款"],
    ["multi_female_xiaohe_taiwan_v3_uranus_bigtts", "小何 3.0", "中文"],
    ["multi_male_kailangdidi_v3_uranus_bigtts", "开朗弟弟 3.0", "中文 · 抖音/剪映同款"],
    ["multi_male_tim_v3_uranus_bigtts", "Tim 3.0", "美式英语"],
    ["multi_female_stokie_v3_uranus_bigtts", "Stokie 3.0", "英式英语"],
    ["multi_female_lisa_v3_uranus_bigtts", "Lisa 3.0", "美式英语"],
    ["multi_female_lisaamused_v3_uranus_bigtts", "Grace 3.0", "美式英语"],
    ["multi_female_dacey_v3_uranus_bigtts", "Dacey 3.0", "美式英语"],
    ["multi_male_emompho_v3_uranus_bigtts", "Mpho 3.0", "美式英语"],
    ["multi_female_emosarah_v3_uranus_bigtts", "Naomi 3.0", "美式英语"]
  ]),
  g("有声阅读", [
    ["multi_female_xiaoxue_v3_uranus_bigtts", "儿童绘本 3.0", "中文"],
    ["multi_male_xuanyijieshuo_v3_uranus_bigtts", "悬疑解说 3.0", "中文 · 抖音/剪映同款"],
    ["multi_female_shaoergushi_v3_uranus_bigtts", "少儿故事 3.0", "中文"],
    ["multi_male_shenyeboke_v3_uranus_bigtts", "深夜播客 3.0", "中文 · 剪映同款"],
    ["multi_male_qingcang_v3_uranus_bigtts", "擎苍 3.0", "中文 · 豆包/抖音同款"],
    ["multi_male_m208_v3_uranus_bigtts", "Levi 3.0", "美式英语"],
    ["multi_male_audiobooknick_v3_uranus_bigtts", "Peter 3.0", "美式英语"],
    ["multi_male_mpho_v3_uranus_bigtts", "Owen 3.0", "美式英语"],
    ["multi_male_benukaudiobook_v3_uranus_bigtts", "Tobias 3.0", "英式英语"],
    ["multi_male_marcus_v3_uranus_bigtts", "Marcus 3.0", "美式英语"]
  ]),
  g("教学场景", [
    ["multi_female_yingyujiaoxue_v3_uranus_bigtts", "Tina老师 3.0", "中文"],
    ["multi_female_zendaya_p1_v3_uranus_bigtts", "Zendaya 3.0", "美式英语"],
    ["multi_female_myra_cmb_v3_uranus_bigtts", "Sunny 3.0", "美式英语"],
    ["multi_female_myra_v3_uranus_bigtts", "Myra 3.0", "美式英语"],
    ["multi_male_michael_kevin_v3_uranus_bigtts", "Michael_Kevin 3.0", "美式英语"],
    ["multi_male_michael_v3_uranus_bigtts", "Hank 3.0", "美式英语"],
    ["multi_female_mel_v3_uranus_bigtts", "Mel 3.0", "美式英语"],
    ["multi_male_kevin_v3_uranus_bigtts", "Kevin 3.0", "美式英语"],
    ["multi_male_josh_coery_v3_uranus_bigtts", "Josiah 3.0", "美式英语"]
  ]),
  g("趣味口音与方言", [
    ["multi_female_changshadialectfemalevoicedb_1_v3_uranus_bigtts", "长沙小湘 3.0", "长沙话"],
    ["multi_male_cantonesemalevoicedb_3_v3_uranus_bigtts", "粤语小滨 3.0", "粤语（香港口音）"],
    ["multi_female_henandialectfemalevoicedb_1_v3_uranus_bigtts", "豫州小妮 3.0", "河南话"],
    ["multi_female_sichuandialectfemalevoicedb_3_v3_uranus_bigtts", "安逸川妹 3.0", "四川话"],
    ["multi_female_cantonesefemalevoicedb_4_v3_uranus_bigtts", "粤语小洁 3.0", "粤语（香港口音）"],
    ["multi_female_sharron_v3_uranus_bigtts", "Sharron 3.0", "美式英语"],
    ["multi_male_motivational-coach_v3_uranus_bigtts", "Rory 3.0", "美式英语"],
    ["multi_female_rachel_p1_v3_uranus_bigtts", "Rachel 3.0", "美式英语"],
    ["multi_male_michael-mouse_v3_uranus_bigtts", "Chip 3.0", "美式英语"],
    ["multi_male_joker_v3_uranus_bigtts", "Joker 3.0", "美式英语"]
  ])
]

export const seedTts2Voices: VoiceGroup[] = [
  g("通用场景", [["zh_female_vv_uranus_bigtts","Vivi 2.0","语种：中文、日文、印尼、墨西哥西班牙语、支持30+语种识别；方言：粤语、上海、河南、北京、天津、四川、陕西、东北"],["zh_female_xiaohe_uranus_bigtts","小何 2.0","语种：中文、支持30+语种识别；方言：粤语、上海、河南、北京、天津、四川、陕西、东北"],["zh_male_m191_uranus_bigtts","云舟 2.0","语种：中文、支持30+语种识别；方言：粤语、上海、河南、北京、天津、四川、陕西、东北"],["zh_male_taocheng_uranus_bigtts","小天 2.0","语种：中文、支持30+语种识别；方言：粤语、上海、河南、北京、天津、四川、陕西、东北"],["zh_male_liufei_uranus_bigtts","刘飞 2.0"],["zh_female_sophie_uranus_bigtts","魅力苏菲 2.0"],["zh_female_qingxinnvsheng_uranus_bigtts","清新女声 2.0"],["zh_female_tianmeixiaoyuan_uranus_bigtts","甜美小源 2.0"],["zh_female_tianmeitaozi_uranus_bigtts","甜美桃子 2.0"],["zh_female_shuangkuaisisi_uranus_bigtts","爽快思思 2.0"],["zh_female_linjianvhai_uranus_bigtts","邻家女孩 2.0"],["zh_male_shaonianzixin_uranus_bigtts","少年梓辛 2.0"],["zh_female_meilinvyou_uranus_bigtts","魅力女友 2.0"],["zh_female_wenroumama_uranus_bigtts","温柔妈妈 2.0"],["zh_male_jieshuoxiaoming_uranus_bigtts","解说小明 2.0"],["zh_female_tvbnv_uranus_bigtts","TVB女声 2.0"],["zh_male_yizhipiannan_uranus_bigtts","译制片男 2.0"],["zh_female_qiaopinv_uranus_bigtts","俏皮女声 2.0"],["zh_male_linjiananhai_uranus_bigtts","邻家男孩 2.0"],["zh_male_ruyaqingnian_uranus_bigtts","儒雅青年 2.0"],["zh_male_wennuanahu_uranus_bigtts","温暖阿虎 2.0"],["zh_male_naiqimengwa_uranus_bigtts","奶气萌娃 2.0"],["zh_female_popo_uranus_bigtts","婆婆 2.0"],["zh_female_gaolengyujie_uranus_bigtts","高冷御姐 2.0"],["zh_male_aojiaobazong_uranus_bigtts","傲娇霸总 2.0"],["zh_male_fanjuanqingnian_uranus_bigtts","反卷青年 2.0"],["zh_female_wenroushunv_uranus_bigtts","温柔淑女 2.0"],["zh_male_huolixiaoge_uranus_bigtts","活力小哥 2.0"],["zh_female_mengyatou_uranus_bigtts","萌丫头 2.0"],["zh_female_tiexinnvsheng_uranus_bigtts","贴心女声 2.0"],["zh_female_jitangmei_uranus_bigtts","鸡汤妹妹 2.0"],["zh_male_cixingjieshuonan_uranus_bigtts","磁性解说男声 2.0"],["zh_male_liangsangmengzai_uranus_bigtts","亮嗓萌仔 2.0"],["zh_female_kailangjiejie_uranus_bigtts","开朗姐姐 2.0"],["zh_male_gaolengchenwen_uranus_bigtts","高冷沉稳 2.0"],["zh_male_shenyeboke_uranus_bigtts","深夜播客 2.0"],["zh_female_jiaochuannv_uranus_bigtts","娇喘女声 2.0"],["zh_male_kailangdidi_uranus_bigtts","开朗弟弟 2.0"],["zh_female_chanmeinv_uranus_bigtts","谄媚女声 2.0"],["zh_female_qinqienv_uranus_bigtts","亲切女声 2.0"],["zh_male_kuailexiaodong_uranus_bigtts","快乐小东 2.0"],["zh_male_kailangxuezhang_uranus_bigtts","开朗学长 2.0"],["zh_male_youyoujunzi_uranus_bigtts","悠悠君子 2.0"],["zh_female_wenjingmaomao_uranus_bigtts","文静毛毛 2.0"],["zh_female_zhixingnv_uranus_bigtts","知性女声 2.0"],["zh_male_qingshuangnanda_uranus_bigtts","清爽男大 2.0"],["zh_male_yuanboxiaoshu_uranus_bigtts","渊博小叔 2.0"],["zh_male_yangguangqingnian_uranus_bigtts","阳光青年 2.0"],["zh_female_qingchezizi_uranus_bigtts","清澈梓梓 2.0"],["zh_female_tianmeiyueyue_uranus_bigtts","甜美悦悦 2.0"],["zh_female_xinlingjitang_uranus_bigtts","心灵鸡汤 2.0"],["zh_male_wenrouxiaoge_uranus_bigtts","温柔小哥 2.0"],["zh_female_roumeinvyou_uranus_bigtts","柔美女友 2.0"],["zh_male_dongfanghaoran_uranus_bigtts","东方浩然 2.0"],["zh_female_wenrouxiaoya_uranus_bigtts","温柔小雅 2.0"],["zh_male_tiancaitongsheng_uranus_bigtts","天才童声 2.0"],["zh_male_guanggaojieshuo_uranus_bigtts","广告解说 2.0"],["ar_female_dina_uranus_bigtts","Dina","阿拉伯语（埃及口音）"],["ar_male_youssef_uranus_bigtts","Youssef","阿拉伯语"],["de_male_sven_uranus_bigtts","Sven","德语"],["en_male_adam-imitation_uranus_bigtts","Rowan","美式英语"],["en_male_alberto_uranus_bigtts","Alberto","美式英语"],["en_male_alex_uranus_bigtts","Alex","美式英语"],["en_female_authoritative-informative_uranus_bigtts","Margaret","美式英语"],["en_male_bill_jones_corey_uranus_bigtts","Bill","美式英语"],["en_male_brad_pitt_p1_uranus_bigtts","Brad_Pitt","美式英语"],["en_female_brittney_uranus_bigtts","Brittney","美式英语"],["en_male_bruce_uranus_bigtts","Adrian","美式英语"],["en_male_cowboy-bob_uranus_bigtts","Bob","美式英语"],["en_male_david_uranus_bigtts","David","美式英语"],["en_male_father-christmas_uranus_bigtts","Alfred","英式英语"],["en_male_fernando-martinez_uranus_bigtts","Felix","美式英语"],["en_male_hades_uranus_bigtts","Beau","美式英语"],["en_male_jamie_uranus_bigtts","Jamie","美式英语"],["en_female_jenny_uranus_bigtts","Jenny","美式英语"],["en_male_jimmy_uranus_bigtts","Jimmy","美式英语"],["en_female_joanne_uranus_bigtts","Joanne","美式英语"],["en_male_marcus_uranus_bigtts","Marcus","美式英语"],["en_male_michael_uranus_bigtts","Hank","美式英语"],["en_male_michael_kevin_uranus_bigtts","Michael_Kevin","美式英语"],["en_female_nadia_uranus_bigtts","Blair","美式英语"],["en_female_natasha_uranus_bigtts","Natasha","美式英语"],["en_male_russell_uranus_bigtts","Russell","英式英语"],["en_male_simba_p1_uranus_bigtts","Simba","美式英语"],["en_female_skye_uranus_bigtts","Skye","美式英语"],["en_male_tom_hiddleston_p1_uranus_bigtts","Tom","美式英语"],["en_male_valentino_uranus_bigtts","Valentino","美式英语"],["en_male_yangguangjieshuonan_uranus_bigtts","Dylan","美式英语"],["es_female_bv084_uranus_bigtts","Gracie","西班牙语"],["es_female_ht_mx_f6_uranus_bigtts","Marisol","西班牙语"],["fr_female_fr_bv078_uranus_bigtts","Simone","法语"],["fr_male_usseau_uranus_bigtts","Usseau","法语"],["id_male_bv160_uranus_bigtts","Rocco","印尼语"],["id_male_bv160dialogue_uranus_bigtts","Jude","印尼语"],["id_female_bv161_uranus_bigtts","Clara","印尼语"],["id_female_bv161dialogue_uranus_bigtts","Sylvia","印尼语"],["id_female_bv161narration_uranus_bigtts","Celeste","印尼语"],["id_female_bv164_uranus_bigtts","Crew","印尼语"],["id_male_han_uranus_bigtts","Han","印尼语"],["id_male_m08_uranus_bigtts","Kyle","印尼语"],["id_female_phulia_uranus_bigtts","Phulia","印尼语"],["ja_female_bv024_uranus_bigtts","Bonnie","日语"],["ja_female_bv522_uranus_bigtts","Hana","日语"],["ja_male_bv524_uranus_bigtts","Ken","日语"],["ja_female_minimi_uranus_bigtts","Minimi","日语"],["ko_male_bv545_uranus_bigtts","Jay","韩语"],["ko_male_m03_uranus_bigtts","Minho","韩语"],["ms_male_ham_uranus_bigtts","Ham","马来语"],["ms_male_naim_uranus_bigtts","Naim","马来语"],["mx_female_bv166dialogue_uranus_bigtts","Lucy","墨西哥西语"],["mx_female_bv166emotion_uranus_bigtts","Rosa","墨西哥西语"],["mx_male_felipe_uranus_bigtts","Felipe","墨西哥西语"],["mx_female_leslie_uranus_bigtts","Leslie","墨西哥西语"],["mx_male_marcelo_uranus_bigtts","Marcelo","墨西哥西语"],["pt_male_bv172_uranus_bigtts","Sam","巴西葡萄牙语"],["pt_female_bv173_uranus_bigtts","Diana","巴西葡萄牙语"],["pt_female_bv173emotion_uranus_bigtts","Lola","巴西葡萄牙语"],["pt_female_bv530_uranus_bigtts","Sofia","巴西葡萄牙语"],["pt_male_bv531_uranus_bigtts","Arthur","巴西葡萄牙语"],["pt_male_martins_uranus_bigtts","Toby","巴西葡萄牙语"],["ru_male_pavel_uranus_bigtts","Pavel","俄语"],["ru_female_sophie_uranus_bigtts","Ksenia","俄语"],["th_female_bv568_happy_uranus_bigtts","Zara","泰语"],["th_female_bv568_hate_uranus_bigtts","Valentina","泰语"],["th_female_bv568_neutral_uranus_bigtts","Mildred","泰语"],["tl_female_annika_uranus_bigtts","Annika","菲律宾语"],["tl_male_ed_uranus_bigtts","Ed","菲律宾语"],["vi_female_hong_uranus_bigtts","Hong","越南语"],["vi_female_ling_uranus_bigtts","Ling","越南语"],["vi_female_ruan_uranus_bigtts","Ruan","越南语"],["vi_female_wu_uranus_bigtts","Wu","越南语"],["vi_male_wumg_uranus_bigtts","Wumg","越南语"],["it_male_enzo_uranus_bigtts","Enzo","意大利语"]]),
  g("角色扮演", [["zh_female_cancan_uranus_bigtts","知性灿灿 2.0"],["zh_female_sajiaoxuemei_uranus_bigtts","撒娇学妹 2.0"],["zh_female_zhishuaiyingzi_uranus_bigtts","直率英子 2.0"],["zh_male_silang_uranus_bigtts","四郎 2.0"],["zh_male_qingcang_uranus_bigtts","擎苍 2.0"],["zh_male_xionger_uranus_bigtts","熊二 2.0"],["zh_female_yingtaowanzi_uranus_bigtts","樱桃丸子 2.0"],["zh_male_lanyinmianbao_uranus_bigtts","懒音绵宝 2.0"],["zh_female_gufengshaoyu_uranus_bigtts","古风少御 2.0"],["zh_male_lubanqihao_uranus_bigtts","鲁班七号 2.0"],["zh_female_linxiao_uranus_bigtts","林潇 2.0"],["zh_female_lingling_uranus_bigtts","玲玲姐姐 2.0"],["zh_female_chunribu_uranus_bigtts","春日部姐姐 2.0"],["zh_male_tangseng_uranus_bigtts","唐僧 2.0"],["zh_male_zhuangzhou_uranus_bigtts","庄周 2.0"],["zh_male_zhubajie_uranus_bigtts","猪八戒 2.0"],["zh_female_ganmaodianyin_uranus_bigtts","感冒电音姐姐 2.0"],["zh_female_nvleishen_uranus_bigtts","女雷神 2.0"],["zh_female_wuzetian_uranus_bigtts","武则天 2.0"],["zh_female_gujie_uranus_bigtts","顾姐 2.0"],["en_male_gollum_uranus_bigtts","Gollum","美式英语"],["en_female_lana_del_rey_kelley_d_p1_uranus_bigtts","Lynn","美式英语"],["en_female_xinwenjieshuonv_uranus_bigtts","Kayla","美式英语"]]),
  g("视频配音", [["zh_female_peiqi_uranus_bigtts","佩奇猪 2.0"],["zh_male_sunwukong_uranus_bigtts","猴哥 2.0"],["zh_male_dayi_uranus_bigtts","大壹 2.0"],["zh_female_mizai_uranus_bigtts","黑猫侦探社咪仔 2.0"],["zh_female_jitangnv_uranus_bigtts","鸡汤女 2.0"],["zh_female_liuchangnv_uranus_bigtts","流畅女声 2.0"],["zh_male_ruyayichen_uranus_bigtts","儒雅逸辰 2.0"],["en_female_allison_uranus_bigtts","Allison","美式英语"],["en_male_evil-guy-oxley_uranus_bigtts","Harrison","美式英语"],["en_female_jane_uranus_bigtts","Jane","美式英语"],["en_male_josh_uranus_bigtts","Josh","美式英语"],["en_male_valentino_corey_uranus_bigtts","Clark","美式英语"],["id_male_bv164dialogue_uranus_bigtts","Elian","印尼语"],["id_female_f20_uranus_bigtts","Chloe","印尼语"],["ja_female_bv520_uranus_bigtts","Poppy","日语"],["ja_female_shirou_uranus_bigtts","Shirou","日语"],["ko_female_bv546_uranus_bigtts","Momo","韩语"],["pt_male_bv172dialogue_uranus_bigtts","Walter","巴西葡萄牙语"],["pt_female_bv173dialogue_uranus_bigtts","Elena","巴西葡萄牙语"],["pt_female_bv173narrator_uranus_bigtts","Emma","巴西葡萄牙语"],["th_female_bv568_sad_uranus_bigtts","Lydia","泰语"],["vi_female_linh_uranus_bigtts","Linh","越南语"],["vi_female_partner_uranus_bigtts","Partner","越南语"]]),
  g("教育场景", [["zh_female_yingyujiaoxue_uranus_bigtts","Tina老师 2.0"]]),
  g("客服场景", [["zh_female_kefunvsheng_uranus_bigtts","暖阳女声 2.0"],["en_female_lana_del_rey_parky_s_p1_uranus_bigtts","Ivy","美式英语"],["en_female_scarlet_p1_uranus_bigtts","Scarlet","美式英语"],["en_female_wenrouzhishijieshuonv_uranus_bigtts","Megan","美式英语"]]),
  g("有声阅读", [["zh_female_xiaoxue_uranus_bigtts","儿童绘本 2.0"],["zh_male_baqiqingshu_uranus_bigtts","霸气青叔 2.0"],["zh_male_xuanyijieshuo_uranus_bigtts","悬疑解说 2.0"],["zh_female_shaoergushi_uranus_bigtts","少儿故事 2.0"],["en_female_brittney_pimintel_uranus_bigtts","Zoe","美式英语"],["en_male_diyuwenrounan_uranus_bigtts","Julian","美式英语"],["en_male_godfather_uranus_bigtts","Godfather","美式英语"],["en_male_knightley_uranus_bigtts","Knightley","英式英语"],["en_female_pleasant-female_uranus_bigtts","Elaine","美式英语"],["en_male_ronald_uranus_bigtts","Ronald","美式英语"],["es_male_dani_uranus_bigtts","Dani","西班牙语"],["es_male_guillem_uranus_bigtts","Guillem","西班牙语"],["fr_male_fr_m29_uranus_bigtts","Maurice","法语"],["id_male_bv160narration_uranus_bigtts","Hugo","印尼语"],["id_male_bv164narration_uranus_bigtts","Ronan","印尼语"],["ko_male_shane_uranus_bigtts","Shane","韩语"],["mx_male_bv165dialogue_uranus_bigtts","Diego","墨西哥西语"],["mx_male_bv165narrator_uranus_bigtts","Marcos","墨西哥西语"],["mx_female_bv166narrator_uranus_bigtts","Freya","墨西哥西语"],["pt_male_bv172narrator_uranus_bigtts","Miles","巴西葡萄牙语"],["ru_female_af07_uranus_bigtts","Amelia","俄语"],["ru_female_irinae_uranus_bigtts","Irinae","俄语"],["th_female_bv568_fear_uranus_bigtts","Iris","泰语"],["th_female_bv568_suprise_uranus_bigtts","Phoebe","泰语"],["tl_female_hervie_uranus_bigtts","Hervie","菲律宾语"]]),
  g("外语音色", [["en_male_tim_uranus_bigtts","Tim","美式英语"],["en_female_dacey_uranus_bigtts","Dacey","美式英语"],["en_female_stokie_uranus_bigtts","Stokie","美式英语"]]),
  g("趣味口音", [["ar_female_fatma_uranus_bigtts","Fatma","阿拉伯语"],["en_male_bill-jones_uranus_bigtts","Jones","美式英语"],["en_male_chandler_p1_uranus_bigtts","Leo","美式英语"],["en_male_cowboy_john_b_uranus_bigtts","John","美式英语"],["en_male_deep-voice_uranus_bigtts","Orion","美式英语"],["en_male_excited-male-voice_uranus_bigtts","Jasper","美式英语"],["en_male_jidongchuanjiaoshi_uranus_bigtts","Blaze","美式英语"],["en_male_joker_uranus_bigtts","Joker","美式英语"],["en_male_michael-mouse_uranus_bigtts","Chip","美式英语"],["en_male_motivational-coach_uranus_bigtts","Rory","美式英语"],["en_female_rachel_p1_uranus_bigtts","Rachel","美式英语"],["en_female_sharron_uranus_bigtts","Sharron","美式英语"],["ja_female_bv521_uranus_bigtts","Aoi","日语"],["ja_female_bv523_uranus_bigtts","Lily","日语"],["ru_male_vlad_uranus_bigtts","Silas","俄语"]]),
  g("教学场景", [["de_female_bv081_uranus_bigtts","Stella","德语"],["en_female_authoritative-british_uranus_bigtts","Charlotte","英式英语"],["en_female_female_tutor_ms-jenny_uranus_bigtts","Holly","美式英语"],["en_female_hayley_uranus_bigtts","Hayley","美式英语"],["en_male_josh_coery_uranus_bigtts","Josiah","美式英语"],["en_male_kevin_uranus_bigtts","Kevin","美式英语"],["en_female_mel_uranus_bigtts","Mel","美式英语"],["en_female_myra_uranus_bigtts","Myra","美式英语"],["en_female_myra_cmb_uranus_bigtts","Sunny","美式英语"],["en_female_zendaya_p1_uranus_bigtts","Zendaya","美式英语"],["fr_female_fr_f47_uranus_bigtts","Camille","法语"],["mx_female_bv065_uranus_bigtts","Irene","墨西哥西语"],["mx_male_ht_mx_m012_uranus_bigtts","Derek","墨西哥西语"],["pt_male_bv172emotion_uranus_bigtts","Vincent","巴西葡萄牙语"],["pt_female_mari_uranus_bigtts","Mari","巴西葡萄牙语"],["pt_male_rael_uranus_bigtts","Rael","巴西葡萄牙语"],["th_female_bv568_angry_uranus_bigtts","Valeria","泰语"]]),
]
