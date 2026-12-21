# MDX example
Copy `ReactExeMdx.tsx`, pass `mdxComponents` to your MDX renderer
(`@mdx-js/react` MDXProvider, `next-mdx-remote`, or Astro MDX
components prop). Fences marked ` ```tsx live ` render as live
artifacts; all other code blocks stay static. For untrusted MDX,
add `config.capabilities` to deny network/libraries by default.
