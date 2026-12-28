import {fromMarkdown} from 'mdast-util-from-markdown'
import {mdxFromMarkdown} from 'mdast-util-mdx'
import {mdxjs} from 'micromark-extension-mdxjs'
export const parseMdx = text => fromMarkdown(text, {extensions:[mdxjs()], mdastExtensions:[mdxFromMarkdown()]})
