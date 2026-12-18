// Each run of adjacent pixels becomes a single rectangle. Build the four paths once per sprite.
function sprite(body: string, shade: string, rows: string[]) {
  const paths: Record<string, string> = { O: '', s: '', '#': '', '*': '' }
  rows.forEach((row, y) => {
    for (const run of row.matchAll(/([Os#*])\1*/g)) {
      const width = run[0].length
      paths[run[1]] += `M${run.index} ${y}h${width}v1h-${width}z`
    }
  })
  return (
    <>
      <path d={paths.O} fill={body} />
      <path d={paths.s} fill={shade} />
      <path d={paths['#']} fill="#282137" />
      <path d={paths['*']} fill="#fff" />
    </>
  )
}

const bots = {
  nova: sprite('#FF8845', '#DA5226', [
    '.......OO.......',
    '.......OO.......',
    '.......ss.......',
    '....OOOOOOOO....',
    '...OOOOOOOOOO...',
    '..OOOOOOOOOOOs..',
    '..OO*##OO*##Os..',
    'O.OO###OO###Os.O',
    'O.OO###OO###Os.O',
    'OOOOOOOOOOOOOOOs',
    'ssOOssOOOOssOsss',
    '..OOOOO##OOOOs..',
    '...sOOOOOOOOs...',
    '....sOssssOs....',
    '....OO....OO....',
    '...sss....sss...',
  ]),
  atlas: sprite('#BEA2FF', '#8D6ADB', [
    '..OO........OO..',
    '...Os......Os...',
    '....O......O....',
    '..OOOOOOOOOOOs..',
    '..OOOOOOOOOOOs..',
    'OsOOOOOOOOOOOOOs',
    'OsO*##OOOO*##OOs',
    'OsO###OOOO###OOs',
    'ssO###OOOO###Oss',
    '..OOOO#OO#OOOs..',
    '..sOOO####OOOs..',
    '.OOsOOOOOOOOsOs.',
    '.Os.ssssssss.Os.',
    '.s..OO....OO..s.',
    '...OOO....OOO...',
    '..ssss....ssss..',
  ]),
  echo: sprite('#4DD8BA', '#16A78C', [
    '...OO......OO...',
    '...OO......OO...',
    '....O......O....',
    '....OOOOOOOO....',
    '..OOOOOOOOOOOs..',
    '.OOOOOOOOOOOOOs.',
    'OOOO*##OO*##OOOs',
    'OOOO###OO###OOOs',
    'sOOO###OO###OOss',
    '.OOOOOOOOOOOOOs.',
    '..OOsO#OO#OsOs..',
    '..sOOOO##OOOOs..',
    '...OOOsOOsOOs...',
    '...OO..OO..OO...',
    '..Os...ss...sO..',
    '.ss..........ss.',
  ]),
}

export default function Bot({ id, size = 32 }: { id: keyof typeof bots; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {bots[id]}
    </svg>
  )
}
