import { GuobaSchemas } from '@/types/guoba'
import { PluginPath } from '@/utils'
import { repoPath, ACTIVITY_ACTIONS } from '@CodeUpdate/utils'
import config from '@/config'
import type { Schemas } from 'trss-yunzai/guoba'
import type { RepositoryConfig } from '@CodeUpdate/utils/repo'
import { CODE_UPDATE_THEMES, DEFAULT_CODE_UPDATE_THEME } from '@CodeUpdate/utils/theme'

const activityFilters: Schemas<RepositoryConfig> = [
  {
    field: 'events',
    label: 'PR/Issue监听事件',
    bottomHelpMessage: '留空使用生命周期事件；评论、标签、正文修改和新代码需手动勾选。转正式/草稿、合并和新代码仅适用于PR。',
    component: 'Select',
    componentProps: {
      mode: 'multiple',
      allowClear: true,
      options: Object.entries(ACTIVITY_ACTIONS).filter(([value]) => value !== 'snapshot').map(([value, label]) => ({ value, label }))
    }
  },
  ...([
    ['labels', '包含标签', '匹配任一标签；留空不限制'],
    ['excludeLabels', '排除标签', '命中任一标签则不推送'],
    ['authors', '包含作者账号', '留空不限制；评论事件按评论作者匹配'],
    ['excludeAuthors', '排除作者账号', '评论事件按评论作者匹配'],
    ['baseBranches', 'PR目标分支', '留空监听所有目标分支；例如 main、dev']
  ] as const).map(([field, label, bottomHelpMessage]) => ({
    field,
    label,
    bottomHelpMessage: `仅PR/Issue生效。${bottomHelpMessage}`,
    component: 'GTags' as const,
    // componentProps: { mode: 'tags', allowClear: true }
  })),
  { field: 'excludeBots', label: '忽略机器人活动', bottomHelpMessage: '仅PR/Issue生效；省略此项时默认开启。', component: 'Switch', defaultValue: true },
  { field: 'includeDrafts', label: '包含草稿PR/Release', bottomHelpMessage: '默认关闭。Release会检查最新草稿的内容修改及转为正式；需配置有读取草稿权限的Token。监听PR转为草稿事件时应开启。', component: 'Switch', defaultValue: false }
]

export const CodeUpdate: GuobaSchemas = [
  {
    component: 'SOFT_GROUP_BEGIN',
    label: 'Git仓库监听配置'
  },
  {
    field: 'CodeUpdate.Auto',
    label: '自动检查开关',
    component: 'Switch'
  },
  {
    field: 'CodeUpdate.repos',
    label: 'GitApi配置',
    bottomHelpMessage: 'Git仓库的接口配置',
    component: 'GSubForm',
    componentProps: {
      multiple: true,
      schemas: [
        {
          field: 'provider',
          label: '仓库提供商',
          component: 'Input',
          componentProps: {
            placeholder: '请输入仓库提供商'
          },
          rules: [
            {
              required: true, message: '不可以为空哦'
            }
          ]
        },
        {
          field: 'token',
          label: '认证Token',
          component: 'InputPassword',
          componentProps: {
            placeholder: '请输入认证Token'
          },
          bottomHelpMessage: 'Gitee 令牌获取地址：https://gitee.com/profile/personal_access_tokens \nGithub 令牌获取地址：https://github.com/settings/tokens \nGitcode 令牌获取地址：https://gitcode.com/setting/token-classic 其他的请自行查找'
        },
        {
          field: 'ApiUrl',
          label: 'Api地址',
          component: 'Input',
          componentProps: {
            placeholder: '请输入Api地址'
          },
          rules: [
            {
              required: true, message: '不可以为空哦'
            }
          ]
        },
        {
          field: 'icon',
          label: '图标',
          component: 'Input',
          bottomHelpMessage: '仓库提供商的图标地址，支持file://、http://、https://等协议，Gitee、GiHhub、GitCode、Gitea内置图标',
          componentProps: {
            placeholder: '请输入图标地址, 不填为默认图标'
          }
        }
      ]
    }
  },
  {
    field: 'CodeUpdate.List',
    label: '推送列表',
    bottomHelpMessage: 'Git仓库推送列表',
    component: 'GSubForm',
    componentProps: {
      multiple: true,
      schemas: [
        {
          field: 'Group',
          helpMessage: '检测到仓库更新后推送的群列表',
          label: '推送群',
          componentProps: {
            placeholder: '点击选择要推送的群'
          },
          component: 'GSelectGroup'
        },
        {
          field: 'QQ',
          helpMessage: '检测到仓库更新后推送的用户列表',
          label: '推送好友',
          componentProps: {
            placeholder: '点击选择要推送的好友'
          },
          component: 'GSelectFriend'
        },
        {
          field: 'AutoPath',
          label: '自动扫描本地插件',
          bottomHelpMessage: '自动扫描监听提交；PR/Issue需在仓库配置中单独添加。',
          component: 'Switch'
        },
        {
          field: 'Exclude',
          label: '排除的仓库',
          component: 'Select',
          componentProps: {
            allowClear: true,
            mode: 'tags',
            get options () {
              return PluginPath.map((i) => ({ value: repoPath(i.repo, i.branch) }))
            }
          }
        },
        {
          field: 'repos',
          label: '监听仓库配置',
          bottomHelpMessage: 'Git仓库推送列表',
          component: 'GSubForm',
          componentProps: {
            multiple: true,
            schemas: [
              {
                field: 'provider',
                label: '仓库提供商',
                component: 'AutoComplete',
                componentProps: {
                  placeholder: '请选择仓库提供商',
                  get options () {
                    return config.CodeUpdate?.repos?.map?.(i => ({ value: i?.provider }))
                  }
                },
                rules: [
                  {
                    required: true, message: '不可以为空哦'
                  }
                ]
              },
              {
                field: 'repo',
                label: '仓库名',
                component: 'Input',
                componentProps: {
                  placeholder: '请输入仓库名'
                },
                rules: [
                  {
                    pattern: /^[^\s]*$/, message: '请勿输入空格'
                  },
                  {
                    pattern: /^([\w-]+)\/([\w.-]+)$/,
                    message: '格式不正确，请使用 所有者/存储库 的格式'
                  },
                  {
                    required: true, message: '不可以为空哦'
                  }
                ]
              },
              {
                field: 'branch',
                label: '分支名',
                bottomHelpMessage: '仅提交监听生效。留空自动获取默认分支；可输入多个分支，输入all每次自动获取并监听全部分支。PR请使用目标分支筛选。',
                defaultValue: [],
                component: 'Select',
                componentProps: {
                  mode: 'tags',
                  allowClear: true,
                  tokenSeparators: [',', '，', ' '],
                  placeholder: '留空使用默认分支，或输入分支名/all',
                  options: [{ label: '全部分支', value: 'all' }]
                }
              },
              {
                field: 'type',
                label: '监听类型',
                component: 'Select',
                defaultValue: ['commits'],
                required: true,
                componentProps: {
                  mode: 'multiple',
                  allowClear: true,
                  options: [
                    { label: '提交', value: 'commits' },
                    { label: '发布', value: 'releases' },
                    { label: 'PR', value: 'pulls' },
                    { label: 'Issues', value: 'issues' }
                  ]
                },
                bottomHelpMessage: '一个仓库可同时选择多个类型，共用下方PR/Issue筛选。PR/Issue支持GitHub、Gitee、Gitcode和Gitea兼容接口；CNB暂不支持。'
              },
              ...activityFilters
            ]
          }
        },
      ]
    }
  },
  {
    field: 'CodeUpdate.RequestEstimateLog',
    label: '仓库请求统计日志',
    bottomHelpMessage: '默认开启；输出监听仓库和预计 API 请求量。仅控制估算日志，不影响自动检查和更新推送。',
    component: 'Switch',
    defaultValue: true
  },
  {
    field: 'CodeUpdate.Cron',
    label: '自动检查定时表达式',
    helpMessage: '修改后重启生效',
    bottomHelpMessage: '支持5/6段，例如每半小时：0 */30 * * * *；第7段年份仅支持通配符*',
    component: 'EasyCron',
    componentProps: {
      placeholder: '请输入Cron表达式',
      hideYear: true
    }
  },
  {
    field: 'CodeUpdate.FirstAdd',
    label: '首次添加仓库是否推送',
    bottomHelpMessage: '首次监听是否推送当前状态；PR/Issue按首次条目上限推送，关闭时只建立基线。',
    component: 'Switch'
  },
  {
    component: 'Divider',
    label: '主题配置'
  },
  {
    field: 'CodeUpdate.badgeStyle',
    label: '是否启用徽章样式',
    bottomHelpMessage: '是否启用提交信息中的徽章样式, fix、feat等字段字段替换。',
    component: 'Switch'
  },
  {
    field: 'CodeUpdate.Theme.Name',
    label: '推送图片主题',
    component: 'Select',
    defaultValue: DEFAULT_CODE_UPDATE_THEME,
    componentProps: {
      options: CODE_UPDATE_THEMES.map(theme => ({ value: theme.name, label: `${theme.label} · ${theme.description}` }))
    },
    bottomHelpMessage: '默认青瓷笺，可自由切换经典原版、原有主题及 50 套精选视觉风格主题。经典原版使用独立暗黑磨砂布局。保存后下次截图生效，展开「主题颜色与布局进阶配置」可自定义非经典原版主题。'
  },
  {
    component: 'GCollapse',
    label: '主题颜色与布局进阶配置',
    componentProps: {
      defaultExpand: false,
      schemas: [
        ...([
          ['Accent', '主题强调色', '标题点缀、链接等的颜色'],
          ['Background', '图片背景色', '整张图片的背景颜色'],
          ['Surface', '卡片背景色', '每条更新卡片的背景颜色'],
          ['Text', '主要文字颜色', '仓库名、标题等主要文字的颜色'],
          ['Muted', '辅助文字颜色', '正文摘要、作者和时间等的颜色'],
          ['Border', '边框颜色', '卡片边框和分隔线的颜色']
        ] as const).map(([field, label, description]) => ({
          field: `CodeUpdate.Theme.${field}` as const,
          label,
          component: 'Input' as const,
          defaultValue: '',
          componentProps: { placeholder: '留空跟随主题，例如 #58a6ff' },
          bottomHelpMessage: `${description}。仅对新主题生效；支持#RGB或#RRGGBB，清空恢复预设。切回经典原版时保留设置，原版外观不受影响。`,
          rules: [{ pattern: /^\s*(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}))?\s*$/, message: '请填写#RGB或#RRGGBB格式的颜色，或留空使用主题预设' }]
        })),
        {
          field: 'CodeUpdate.Theme.Width',
          label: '推送图片布局宽度',
          component: 'InputNumber',
          defaultValue: 640,
          componentProps: { min: 520, max: 1000, precision: 0 },
          bottomHelpMessage: '仅对新主题生效，单位像素；实际输出还会应用渲染精度缩放。内容较多时可适当加宽。'
        },
        {
          field: 'CodeUpdate.Theme.Radius',
          label: '更新卡片圆角',
          component: 'InputNumber',
          defaultValue: 16,
          componentProps: { min: 0, max: 28, precision: 0 },
          bottomHelpMessage: '仅对新主题生效，单位像素，0为直角。'
        }
      ]
    }
  },
  {
    component: 'Divider',
    label: '内容展示'
  },
  {
    field: 'CodeUpdate.timeFormat',
    label: '日期格式',
    bottomHelpMessage: '推送显示的日期格式',
    component: 'RadioGroup',
    componentProps: {
      options: [
        { label: '多久前', value: 1 },
        { label: '日期加时间', value: 2 },
        { label: '自适应日期加时间', value: 3 }
      ]
    },
    required: true
  },
  {
    field: 'CodeUpdate.Release.ShowAssets',
    label: 'Release展示附件',
    component: 'Switch',
    defaultValue: true,
    bottomHelpMessage: '在推送图片中展示附件名称和大小；草稿开关位于下方仓库配置。'
  },
  {
    field: 'CodeUpdate.Release.AssetLimit',
    label: 'Release附件展开数量',
    component: 'InputNumber',
    defaultValue: 5,
    componentProps: { min: -1, precision: 0 },
    bottomHelpMessage: '默认5；超出部分显示“已折叠N个文件”。0折叠全部，-1展示全部。'
  },
  {
    field: 'CodeUpdate.Release.BodyLimit',
    label: 'Release正文折叠阈值',
    component: 'InputNumber',
    defaultValue: 2000,
    componentProps: { min: 0, max: 10000, precision: 0 },
    bottomHelpMessage: '按Unicode字符数计算，默认2000；填0不折叠。超过阈值时在卡片正文末尾显示提示，开启发送链接后附发布页链接。'
  },
  {
    field: 'CodeUpdate.Commit.BodyLimit',
    label: '提交正文折叠阈值',
    component: 'InputNumber',
    defaultValue: 2000,
    componentProps: { min: 0, max: 10000, precision: 0 },
    bottomHelpMessage: '按Unicode字符数计算，默认2000；填0不折叠。超过阈值时在卡片正文末尾显示提示，开启发送链接后附提交链接。'
  },
  {
    field: 'CodeUpdate.Commit.ShowDiff',
    label: '提交展示代码diff',
    component: 'Switch',
    defaultValue: false,
    bottomHelpMessage: '默认关闭。仅确认需要推送新提交后额外获取diff；无更新检查和失败重试不重复获取。不可用时回退原提交样式，保留commit变更统计。自动推送与手动预览共用。'
  },
  {
    field: 'CodeUpdate.Commit.DiffMaxFiles',
    label: '提交diff展开文件上限',
    component: 'InputNumber',
    defaultValue: 3,
    componentProps: { min: 1, max: 20 },
    bottomHelpMessage: '每条提交默认3个文件；超过上限时展示部分文件列表并收起代码。'
  },
  {
    field: 'CodeUpdate.Commit.DiffMaxLines',
    label: '提交diff展开行数上限',
    component: 'InputNumber',
    defaultValue: 40,
    componentProps: { min: 1, max: 200 },
    bottomHelpMessage: '每条提交默认40行，包含代码及上下文；超过时收起为摘要。完整内容可通过提交原文查看。'
  },
  {
    field: 'CodeUpdate.Activity.PageSize',
    label: '提交/PR/Issue每页数量',
    component: 'InputNumber',
    componentProps: { min: 1, max: 100 },
    bottomHelpMessage: '提交按SHA获取新增历史，PR/Issue按更新时间增量获取；CNB提交使用父链扫描预算。'
  },
  {
    field: 'CodeUpdate.Activity.MaxPages',
    label: '提交/PR/Issue最多获取页数',
    component: 'InputNumber',
    componentProps: { min: 1, max: 1000 },
    bottomHelpMessage: '达到上限且尚有数据时保留原进度；大型仓库可调高。'
  },
  {
    field: 'CodeUpdate.Activity.InitialLimit',
    label: 'PR/Issue首次及预览条目上限',
    component: 'InputNumber',
    componentProps: { min: 1, max: 100 }
  },
  {
    field: 'CodeUpdate.Activity.BatchSize',
    label: '提交/PR/Issue自动推送每条消息上限',
    component: 'InputNumber',
    componentProps: { min: 1, max: 50 },
    bottomHelpMessage: '自动推送超过上限时分批发送，每批成功后独立确认；手动预览汇总后一次回复，仍按分片阈值截图。'
  },
  {
    field: 'CodeUpdate.Activity.BodyLimit',
    label: 'PR/Issue正文摘要长度',
    component: 'InputNumber',
    componentProps: { min: 0, max: 10000 },
    bottomHelpMessage: '评论同样生效；填0只展示标题和状态。'
  },
  {
    field: 'CodeUpdate.Activity.OverlapSeconds',
    label: 'PR/Issue增量回看秒数',
    component: 'InputNumber',
    componentProps: { min: 1, max: 3600 },
    bottomHelpMessage: '处理更新时间的边界重叠，已检测过的事件不会重复入队。'
  },
  {
    field: 'CodeUpdate.Activity.SendLinks',
    label: '发送原文链接',
    component: 'Switch',
    bottomHelpMessage: 'PR/Issue附原始链接；提交或Release正文折叠时附对应页面链接；提交或PR开启diff时附差异链接。'
  },
  {
    field: 'CodeUpdate.Activity.ShowDiff',
    label: 'PR展示代码diff',
    component: 'Switch',
    bottomHelpMessage: '默认关闭。仅PR活动卡片展示代码差异；过大时自动收起为摘要。评论通知沿用正文摘要。'
  },
  {
    field: 'CodeUpdate.Activity.DiffMaxFiles',
    label: 'PR diff展开文件上限',
    component: 'InputNumber',
    componentProps: { min: 1, max: 20 },
    bottomHelpMessage: '默认3；超过上限时展示部分文件列表并收起代码。'
  },
  {
    field: 'CodeUpdate.Activity.DiffMaxLines',
    label: 'PR diff展开行数上限',
    component: 'InputNumber',
    componentProps: { min: 1, max: 200 },
    bottomHelpMessage: '默认40；按所有文件的代码及上下文总行数判断。完整内容可通过PR原始链接查看，附带可点击链接需开启上方选项。'
  },
  {
    component: 'Divider',
    label: '其它功能配置'
  },
  {
    field: 'CodeUpdate.Translate',
    label: '更新内容翻译',
    bottomHelpMessage: '开启后会在截图渲染前将提交、Release、PR、Issue及评论内容翻译为简体中文。',
    component: 'Switch'
  },
  {
    field: 'CodeUpdate.TranslateApi',
    label: '翻译接口地址',
    bottomHelpMessage: '默认使用Google公共翻译接口；也支持包含 {text} / {q} / {target} 占位符的GET接口模板。',
    component: 'Input',
    componentProps: {
      placeholder: '请输入翻译接口地址'
    }
  },
  {
    field: 'CodeUpdate.TranslateName',
    label: '翻译提示名称',
    bottomHelpMessage: '经过翻译的更新内容会在图片中显示此名称，例如：Google 翻译。',
    component: 'Input',
    componentProps: {
      placeholder: '请输入翻译提示名称'
    }
  },
  {
    field: 'CodeUpdate.multiPage',
    label: '推送分片截图阈值',
    bottomHelpMessage: '自动推送与手动推送仓库更新均按此数量决定是否分片，填 -1 关闭；手动汇总后的全部分片在同一次回复中发送。',
    component: 'InputNumber',
    componentProps: {
      min: -1,
      max: 20,
      placeholder: '请输入数量，-1 关闭'
    },
    required: true,
  }
]
