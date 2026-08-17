import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowRight,
  BarChart3,
  Binary,
  Braces,
  Check,
  ChevronDown,
  Circle,
  Code2,
  Copy,
  Cpu,
  Database,
  FileCode2,
  Gauge,
  GitBranch,
  GitFork,
  Layers3,
  Pause,
  Play,
  RotateCcw,
  Server,
  SkipBack,
  SkipForward,
  Sparkles,
  Terminal,
  TrendingUp,
  Upload,
  X,
  Zap,
} from 'lucide-react'

type Language = 'Python' | 'JavaScript' | 'C++' | 'Java'

type TraceRow = {
  step: number
  val: number | string
  expr: string
  cond: boolean
  action: string
  output: string
}

type CallFrame = {
  functionName: string
  args: Record<string, unknown>
  line: number
  depth: number
  returnValue?: unknown
}

type ExecutionStep = {
  line: number
  title: string
  detail: string
  kind: 'start' | 'declare' | 'call' | 'function' | 'loop' | 'condition' | 'update' | 'output' | 'return'
  environment: Record<string, unknown>
  output: string[]
  callStack?: CallFrame[]
  currentVal?: number | string
  currentIndex?: number
  conditionExpr?: string
  conditionResult?: boolean
  actionText?: string
  outputVal?: string
  functionName?: string
  functionArgs?: Record<string, unknown>
  returnValue?: unknown
  isRecursion?: boolean
  recursionDepth?: number
}

type TraceAnalysis = {
  arrayName: string
  arrayType: string
  arrayElements: (number | string)[]
  loopVar: string
  conditionPattern: string
  actionPattern: string
  steps: ExecutionStep[]
  tableRows: TraceRow[]
  printedValues: (number | string)[]
  isFunctionCode?: boolean
}

type Sample = {
  language: Language
  label: string
  description: string
  code: string
}

const samples: Sample[] = [
  {
    language: 'Python',
    label: 'Recursive Factorial',
    description: 'Traces recursive function calls, stack frames, and unwinding returns',
    code: `def factorial(n):
    if n <= 1:
        return 1
    return n * factorial(n - 1)

result = factorial(4)
print(result)`,
  },
  {
    language: 'JavaScript',
    label: 'Recursive Fibonacci',
    description: 'Traces recursive tree branching and return resolution',
    code: `function fib(n) {
  if (n <= 1) {
    return n;
  }
  return fib(n - 1) + fib(n - 2);
}

const res = fib(4);
console.log(res);`,
  },
  {
    language: 'Python',
    label: 'Filter Even Numbers',
    description: 'Iterate through an array, test parity condition, and stream outputs',
    code: `numbers = [4, 7, 2, 9, 6]

for i in numbers:
    if i % 2 == 0:
        print(i)`,
  },
  {
    language: 'C++',
    label: 'Temperature Filter',
    description: 'Process array temperatures against a warm threshold',
    code: `#include <iostream>
using namespace std;

int main() {
    int temps[5] = {18, 28, 15, 30, 22};
    for (int i = 0; i < 5; i++) {
        if (temps[i] > 20) {
            cout << temps[i] << endl;
        }
    }
    return 0;
}`,
  },
]

function safeEvaluate(expression: string, environment: Record<string, unknown>): unknown {
  let expr = expression.trim().replace(/;$/, '')
  if (/^-?\d+(\.\d+)?$/.test(expr)) return Number(expr)
  if (/^(true|false)$/i.test(expr)) return expr.toLowerCase() === 'true'
  if (/^(['"]).*\1$/.test(expr)) return expr.slice(1, -1)

  if (Object.prototype.hasOwnProperty.call(environment, expr)) {
    return environment[expr]
  }

  // Substitute variables in environment
  const entries = Object.entries(environment)
    .filter(([, v]) => ['number', 'boolean', 'string'].includes(typeof v))
    .sort(([a], [b]) => b.length - a.length)

  for (const [k, v] of entries) {
    if (typeof v === 'string') {
      expr = expr.replace(new RegExp(`\\b${k}\\b`, 'g'), JSON.stringify(v))
    } else {
      expr = expr.replace(new RegExp(`\\b${k}\\b`, 'g'), String(v))
    }
  }

  expr = expr.replace(/\b(True|true)\b/g, 'true').replace(/\b(False|false)\b/g, 'false')

  try {
    return Function(`"use strict"; return (${expr})`)() as unknown
  } catch {
    return expr.replace(/^['"]|['"]$/g, '')
  }
}

function parseCustomCode(code: string, language: Language): TraceAnalysis {
  const rawCode = code.trim()
  if (!rawCode) {
    return {
      arrayName: 'data',
      arrayType: 'List',
      arrayElements: [1, 2, 3],
      loopVar: 'i',
      conditionPattern: 'true',
      actionPattern: 'print(i)',
      steps: [{
        line: 1,
        title: 'Ready',
        detail: 'Enter or paste code to trace execution.',
        kind: 'start',
        environment: {},
        output: [],
        currentVal: 1,
        currentIndex: 0,
      }],
      tableRows: [],
      printedValues: [],
    }
  }

  const linesWithNum = code.split('\n').map((text, idx) => ({
    line: idx + 1,
    text: text.trim(),
    raw: text,
    indent: text.search(/\S/) >= 0 ? text.search(/\S/) : 0,
  }))

  // =========================================================================
  // 1. CHECK FOR FUNCTION DEFINITIONS (Python, JS, C++, Java)
  // =========================================================================
  let fnDef: {
    name: string
    params: string[]
    headerLine: number
    bodyLines: { line: number; text: string }[]
    isRecursive: boolean
  } | null = null

  for (let i = 0; i < linesWithNum.length; i++) {
    const item = linesWithNum[i]
    const pyDef = item.text.match(/^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:/)
    const jsDef = item.text.match(/^function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/) || item.text.match(/^(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*\(([^)]*)\)\s*=>/)
    const cppDef = item.text.match(/^(?:int|float|double|void|bool|auto|public|static|\s)+\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{?/)

    const match = pyDef || jsDef || (cppDef && cppDef[1] !== 'main' && cppDef[1] !== 'Main' ? cppDef : null)
    if (match) {
      const name = match[1]
      const params = match[2].split(',').map((s) => s.trim().split(/\s+/).pop()!).filter(Boolean)
      const headerLine = item.line
      const bodyLines: { line: number; text: string }[] = []

      for (let j = i + 1; j < linesWithNum.length; j++) {
        const nextItem = linesWithNum[j]
        if (!nextItem.text) continue
        if (pyDef) {
          const indent = linesWithNum[j].raw.search(/\S/)
          if (indent === 0 && !nextItem.text.startsWith('#')) break
        } else {
          if (nextItem.text.startsWith('int main') || (nextItem.text === '}' && bodyLines.length > 0 && nextItem.raw.search(/\S/) === 0)) {
            break
          }
        }
        bodyLines.push(nextItem)
      }

      const bodyText = bodyLines.map((b) => b.text).join(' ')
      const isRecursive = bodyText.includes(`${name}(`)

      fnDef = {
        name,
        params: params.length > 0 ? params : ['n'],
        headerLine,
        bodyLines,
        isRecursive,
      }
      break
    }
  }

  // =========================================================================
  // 2. IF A FUNCTION IS DETECTED, EXECUTE AS FUNCTION TRACE WITH CALL STACK
  // =========================================================================
  if (fnDef) {
    let callLine = linesWithNum.length
    let initialArgVal = 4
    let resultVar = 'result'
    let printLine = linesWithNum.length

    for (const item of linesWithNum) {
      if (item.line === fnDef.headerLine) continue
      const callMatch = item.text.match(new RegExp(`(?:([A-Za-z_]\\w*)\\s*=\\s*)?${fnDef.name}\\s*\\(([^)]*)\\)`))
      if (callMatch) {
        callLine = item.line
        if (callMatch[1]) resultVar = callMatch[1]
        const rawArg = callMatch[2].trim()
        if (rawArg && !isNaN(Number(rawArg))) {
          initialArgVal = Number(rawArg)
        }
      }
      if (item.text.includes('print(') || item.text.includes('console.log') || item.text.includes('cout')) {
        printLine = item.line
      }
    }

    const steps: ExecutionStep[] = []
    const tableRows: TraceRow[] = []
    const printedValues: (number | string)[] = []
    const outputStream: string[] = []
    const currentStack: CallFrame[] = []

    // Step 1: Function Definition in Scope
    steps.push({
      line: fnDef.headerLine,
      title: `Define Function: ${fnDef.name}(${fnDef.params.join(', ')})`,
      detail: `Registered function '${fnDef.name}' into execution scope.`,
      kind: 'declare',
      environment: { [fnDef.name]: `<function ${fnDef.name}>` },
      output: [],
      callStack: [],
    })

    // Step 2: Caller Line
    steps.push({
      line: callLine,
      title: `Main Thread: Call ${fnDef.name}(${initialArgVal})`,
      detail: `Invoking function '${fnDef.name}' with argument ${fnDef.params[0] || 'n'} = ${initialArgVal}.`,
      kind: 'call',
      environment: { [fnDef.name]: `<function ${fnDef.name}>`, [fnDef.params[0] || 'n']: initialArgVal },
      output: [],
      callStack: [],
      currentVal: initialArgVal,
    })

    // Find base condition line and return lines inside function
    let baseCondLine = fnDef.bodyLines[0]?.line ?? (fnDef.headerLine + 1)
    let baseCondExpr = `${fnDef.params[0] || 'n'} <= 1`
    let baseReturnLine = fnDef.bodyLines[1]?.line ?? (fnDef.headerLine + 2)
    let baseReturnExpr = '1'
    let recursiveReturnLine = fnDef.bodyLines[fnDef.bodyLines.length - 1]?.line ?? (fnDef.headerLine + 3)

    for (const bLine of fnDef.bodyLines) {
      if (bLine.text.startsWith('if')) {
        baseCondLine = bLine.line
        const ifM = bLine.text.match(/^if\s*\(?(.+?)\)?\s*:?\s*\{?$/)
        if (ifM) baseCondExpr = ifM[1].replace(/;$/, '').trim()
      } else if (bLine.text.startsWith('return') && !bLine.text.includes(fnDef.name)) {
        baseReturnLine = bLine.line
        baseReturnExpr = bLine.text.replace(/^return\s*/, '').replace(/;$/, '').trim() || '1'
      } else if (bLine.text.startsWith('return') && bLine.text.includes(fnDef.name)) {
        recursiveReturnLine = bLine.line
      }
    }

    const recordedNValues: number[] = []

    // Recursive Execution Tracer Function
    function runRecursiveTrace(nVal: number, depth: number): number {
      recordedNValues.push(nVal)
      const frame: CallFrame = {
        functionName: fnDef!.name,
        args: { [fnDef!.params[0] || 'n']: nVal },
        line: fnDef!.headerLine,
        depth,
      }
      currentStack.push(frame)

      // Step A: Enter Function Definition Header
      steps.push({
        line: fnDef!.headerLine,
        title: `Enter ${fnDef!.name}(${nVal}) [Depth ${depth}]`,
        detail: `Pushed call stack frame #${depth}. Parameter ${fnDef!.params[0] || 'n'} = ${nVal}.`,
        kind: 'function',
        environment: { [fnDef!.name]: `<function>`, [fnDef!.params[0] || 'n']: nVal, stack_depth: depth },
        output: [...outputStream],
        callStack: [...currentStack],
        currentVal: nVal,
        currentIndex: depth - 1,
        functionName: fnDef!.name,
        functionArgs: { [fnDef!.params[0] || 'n']: nVal },
        isRecursion: true,
        recursionDepth: depth,
      })

      // Step B: Base Condition Evaluation Line
      const evalCondStr = baseCondExpr.replace(new RegExp(`\\b${fnDef!.params[0] || 'n'}\\b`, 'g'), String(nVal))
      const isBaseCase = Boolean(safeEvaluate(evalCondStr, { [fnDef!.params[0] || 'n']: nVal }))

      tableRows.push({
        step: steps.length,
        val: nVal,
        expr: `${fnDef!.name}(${nVal}) ➔ ${evalCondStr}`,
        cond: isBaseCase,
        action: isBaseCase ? `Return Base (${baseReturnExpr})` : `Recurse ${fnDef!.name}(${nVal - 1})`,
        output: isBaseCase ? '1' : '-',
      })

      steps.push({
        line: baseCondLine,
        title: isBaseCase ? `Base Check (${evalCondStr}) ➔ True` : `Base Check (${evalCondStr}) ➔ False`,
        detail: isBaseCase
          ? `Base condition met (${evalCondStr}) ➔ True. Returning base value.`
          : `Base condition false (${evalCondStr}) ➔ False. Advancing to recursive call.`,
        kind: 'condition',
        environment: { [fnDef!.name]: `<function>`, [fnDef!.params[0] || 'n']: nVal, stack_depth: depth },
        output: [...outputStream],
        callStack: [...currentStack],
        currentVal: nVal,
        currentIndex: depth - 1,
        conditionExpr: evalCondStr,
        conditionResult: isBaseCase,
        functionName: fnDef!.name,
        isRecursion: true,
        recursionDepth: depth,
      })

      if (isBaseCase || depth >= 10) {
        // Step C: Base Case Return Line
        const baseVal = Number(safeEvaluate(baseReturnExpr.replace(new RegExp(`\\b${fnDef!.params[0] || 'n'}\\b`, 'g'), String(nVal)), { [fnDef!.params[0] || 'n']: nVal })) || (nVal <= 0 ? 0 : 1)
        frame.returnValue = baseVal

        steps.push({
          line: baseReturnLine,
          title: `Return Base Value: ${baseVal}`,
          detail: `Executing 'return ${baseReturnExpr}'. Value ${baseVal} returned to Depth ${depth - 1 || 'Main'}.`,
          kind: 'return',
          environment: { [fnDef!.name]: `<function>`, [fnDef!.params[0] || 'n']: nVal, return_val: baseVal },
          output: [...outputStream],
          callStack: [...currentStack],
          currentVal: nVal,
          currentIndex: depth - 1,
          returnValue: baseVal,
          functionName: fnDef!.name,
          isRecursion: true,
          recursionDepth: depth,
        })

        currentStack.pop()
        return baseVal
      }

      // Step D: Recursive Call Step Line
      const nextN = nVal - 1
      steps.push({
        line: recursiveReturnLine,
        title: `Recursive Call: ${fnDef!.name}(${nextN})`,
        detail: `Evaluating '${fnDef!.params[0] || 'n'} * ${fnDef!.name}(${nextN})'. Pushing frame for depth ${depth + 1}...`,
        kind: 'call',
        environment: { [fnDef!.name]: `<function>`, [fnDef!.params[0] || 'n']: nVal, stack_depth: depth },
        output: [...outputStream],
        callStack: [...currentStack],
        currentVal: nVal,
        currentIndex: depth - 1,
        functionName: fnDef!.name,
        isRecursion: true,
        recursionDepth: depth,
      })

      // Recurse into child
      const childResult = runRecursiveTrace(nextN, depth + 1)
      const computedResult = nVal * childResult
      frame.returnValue = computedResult

      // Step E: Unwind & Return Line
      steps.push({
        line: recursiveReturnLine,
        title: `Unwind Depth ${depth}: ${fnDef!.name}(${nVal}) = ${computedResult}`,
        detail: `Computed ${nVal} * ${childResult} = ${computedResult}. Returning value and popping stack frame #${depth}.`,
        kind: 'return',
        environment: { [fnDef!.name]: `<function>`, [fnDef!.params[0] || 'n']: nVal, return_val: computedResult },
        output: [...outputStream],
        callStack: [...currentStack],
        currentVal: nVal,
        currentIndex: depth - 1,
        returnValue: computedResult,
        functionName: fnDef!.name,
        isRecursion: true,
        recursionDepth: depth,
      })

      currentStack.pop()
      return computedResult
    }

    const finalResult = runRecursiveTrace(initialArgVal, 1)
    outputStream.push(String(finalResult))
    printedValues.push(finalResult)

    // Final Caller Step & Print Step
    steps.push({
      line: callLine,
      title: `Assignment: ${resultVar} = ${finalResult}`,
      detail: `Main thread received return value ${finalResult} from ${fnDef.name}(${initialArgVal}).`,
      kind: 'update',
      environment: { [resultVar]: finalResult, [fnDef.name]: `<function>` },
      output: [...outputStream],
      callStack: [],
      currentVal: finalResult,
    })

    steps.push({
      line: printLine,
      title: `StdOut Stream: ${finalResult}`,
      detail: `Printed final result ${finalResult} to console terminal buffer.`,
      kind: 'output',
      environment: { [resultVar]: finalResult },
      output: [...outputStream],
      callStack: [],
      currentVal: finalResult,
      outputVal: String(finalResult),
    })

    return {
      arrayName: fnDef.name,
      arrayType: 'Call Tree',
      arrayElements: recordedNValues,
      loopVar: fnDef.params[0] || 'n',
      conditionPattern: baseCondExpr,
      actionPattern: `return n * ${fnDef.name}(n-1)`,
      steps,
      tableRows,
      printedValues,
      isFunctionCode: true,
    }
  }

  // =========================================================================
  // 3. UNIVERSAL LINE-BY-LINE & INDENTATION-AWARE LOOP / BRANCH INTERPRETER
  // =========================================================================
  let arrayName = 'numbers'
  let arrayType = 'List'
  let arrayElements: (number | string)[] = [12, 32, 42, 4, 21, 2, 24]
  let loopVar = 'i'
  let conditionPattern = 'true'
  let actionPattern = 'print(i)'
  const globalEnv: Record<string, unknown> = {}
  let foundArray = false
  let declLine = 1

  // 3.1 Extract Array Declarations (supports n = [...], data = [...], { ... })
  for (const item of linesWithNum) {
    const arrBracketMatch = item.text.match(/(?:const|let|var|int\[\]|float\[\]|double\[\]|auto|vector<[^>]+>)?\s*([A-Za-z_]\w*)\s*=\s*\[([\s\S]*?)\]/)
    const arrBraceMatch = item.text.match(/(?:int|float|double|int\[\]|float\[\]|double\[\]|auto|vector<[^>]+>)\s+([A-Za-z_]\w*)(?:\[\d*\])?\s*=\s*\{([\s\S]*?)\}/)

    if (arrBracketMatch) {
      arrayName = arrBracketMatch[1]
      arrayType = language === 'Python' ? 'List' : 'Array'
      declLine = item.line
      const itemsRaw = arrBracketMatch[2].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
      if (itemsRaw.length > 0) {
        arrayElements = itemsRaw.map((v) => (isNaN(Number(v)) ? v : Number(v)))
        foundArray = true
      }
      break
    } else if (arrBraceMatch) {
      arrayName = arrBraceMatch[1]
      arrayType = 'Array'
      declLine = item.line
      const itemsRaw = arrBraceMatch[2].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean)
      if (itemsRaw.length > 0) {
        arrayElements = itemsRaw.map((v) => (isNaN(Number(v)) ? v : Number(v)))
        foundArray = true
      }
      break
    }
  }

  // 3.2 Python range() loop fallback
  if (!foundArray) {
    for (const item of linesWithNum) {
      const rangeMatch = item.text.match(/for\s+([A-Za-z_]\w*)\s+in\s+range\s*\(([\s\S]*?)\):?/)
      if (rangeMatch) {
        loopVar = rangeMatch[1]
        arrayName = 'range'
        arrayType = 'Range'
        declLine = item.line
        const args = rangeMatch[2].split(',').map((s) => Number(s.trim())).filter((n) => !isNaN(n))
        let start = 0
        let stop = 5
        let step = 1
        if (args.length === 1) stop = args[0]
        else if (args.length === 2) { start = args[0]; stop = args[1] }
        else if (args.length >= 3) { start = args[0]; stop = args[1]; step = args[2] || 1 }
        const rangeElems: number[] = []
        if (step > 0) {
          for (let r = start; r < stop && rangeElems.length < 50; r += step) rangeElems.push(r)
        } else if (step < 0) {
          for (let r = start; r > stop && rangeElems.length < 50; r += step) rangeElems.push(r)
        }
        if (rangeElems.length > 0) {
          arrayElements = rangeElems
          foundArray = true
        }
        break
      }
    }
  }

  // 3.3 Extract scalar constants in code
  for (const item of linesWithNum) {
    const scalarMatch = item.text.match(/^(?:const|let|var|int|float|double)?\s*([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)\s*;?$/)
    if (scalarMatch && scalarMatch[1] !== arrayName && scalarMatch[1] !== loopVar) {
      globalEnv[scalarMatch[1]] = Number(scalarMatch[2])
    }
  }

  // 3.4 Detect loop headers (Python, JS, C++, Java)
  let loopHeaderLine = 1
  for (const item of linesWithNum) {
    const pyLoop = item.text.match(/^for\s+([A-Za-z_]\w*)\s+in\s+([A-Za-z_]\w*):?/)
    const jsForOf = item.text.match(/^for\s*\(\s*(?:const|let|var)?\s*([A-Za-z_]\w*)\s+of\s+([A-Za-z_]\w*)\s*\)/)
    const jsCppForIndex = item.text.match(/^for\s*\(\s*(?:let|var|int)?\s*([A-Za-z_]\w*)\s*=\s*0\s*;\s*\1\s*<\s*([A-Za-z_]\w*|\d+)/)
    const cppRangeFor = item.text.match(/^for\s*\(\s*(?:auto|int|const\s+int&)?\s*([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*)\s*\)/)

    if (pyLoop) {
      loopVar = pyLoop[1]
      if (!foundArray && pyLoop[2] !== 'range') arrayName = pyLoop[2]
      loopHeaderLine = item.line
      break
    } else if (jsForOf) {
      loopVar = jsForOf[1]
      if (!foundArray) arrayName = jsForOf[2]
      loopHeaderLine = item.line
      break
    } else if (jsCppForIndex) {
      loopVar = jsCppForIndex[1]
      loopHeaderLine = item.line
      break
    } else if (cppRangeFor) {
      loopVar = cppRangeFor[1]
      if (!foundArray) arrayName = cppRangeFor[2]
      loopHeaderLine = item.line
      break
    }
  }

  // 3.5 Parse structure of loop body with indentation & if/else blocks
  let ifLine: number | null = null
  let ifCondition: string = 'true'
  const trueBranchLines: { line: number; text: string; actionType: 'print' | 'assign' | 'other'; expr: string }[] = []
  let elseLine: number | null = null
  const falseBranchLines: { line: number; text: string; actionType: 'print' | 'assign' | 'other'; expr: string }[] = []
  const defaultLoopBodyLines: { line: number; text: string; actionType: 'print' | 'assign' | 'other'; expr: string }[] = []

  let inIf = false
  let inElse = false

  for (const item of linesWithNum) {
    if (item.line <= loopHeaderLine) continue
    if (!item.text || item.text.startsWith('#') || item.text.startsWith('//')) continue

    const ifMatch = item.text.match(/^if\s*\(?(.+?)\)?\s*:?\s*\{?$/)
    const elseMatch = item.text.match(/^else\s*:?\s*\{?$/)

    if (ifMatch && !ifMatch[1].startsWith('__') && !ifMatch[1].includes('main')) {
      ifLine = item.line
      ifCondition = ifMatch[1].replace(/;$/, '').replace(/{$/, '').trim()
      conditionPattern = ifCondition
      inIf = true
      inElse = false
      continue
    }

    if (elseMatch) {
      elseLine = item.line
      inElse = true
      inIf = false
      continue
    }

    // Extract print/output/assign statement
    const printMatch = item.text.match(/(?:print|console\.log|cout|System\.out\.println)\s*\(([\s\S]*?)\)|cout\s*<<\s*([\s\S]*?)(?:<<\s*endl|;|$)/)
    let actionType: 'print' | 'assign' | 'other' = 'other'
    let expr = item.text

    if (printMatch) {
      actionType = 'print'
      expr = (printMatch[1] ?? printMatch[2] ?? '').trim().replace(/;$/, '')
      actionPattern = item.text.replace(/;$/, '').trim()
    }

    const stmtObj = { line: item.line, text: item.text, actionType, expr }

    if (inElse) {
      falseBranchLines.push(stmtObj)
    } else if (inIf) {
      trueBranchLines.push(stmtObj)
    } else {
      defaultLoopBodyLines.push(stmtObj)
    }
  }

  // 3.6 Fallback if no array detected
  if (!foundArray) {
    const allNumsInCode = rawCode.match(/\b-?\d+(\.\d+)?\b/g)
    if (allNumsInCode && allNumsInCode.length >= 2) {
      arrayElements = Array.from(new Set(allNumsInCode.slice(0, 10).map((n) => Number(n))))
      arrayName = 'n'
    } else {
      arrayElements = [12, 32, 42, 4, 21, 2, 24]
      arrayName = 'n'
    }
  }

  globalEnv[arrayName] = arrayElements
  for (const [k, v] of Object.entries(globalEnv)) {
    if (typeof v === 'number' || typeof v === 'string') {
      globalEnv[k] = v
    }
  }

  const outputStream: string[] = []
  const tableRows: TraceRow[] = []
  const printedValues: (number | string)[] = []
  const steps: ExecutionStep[] = []

  // Step 0: Allocation line
  steps.push({
    line: declLine,
    title: `Initialize ${arrayName}`,
    detail: `Allocated array '${arrayName}' with ${arrayElements.length} elements: [${arrayElements.join(', ')}].`,
    kind: 'start',
    environment: { ...globalEnv },
    output: [],
    currentVal: arrayElements[0] ?? 0,
    currentIndex: 0,
  })

  // Execute loop iterations
  arrayElements.forEach((val, idx) => {
    const stepNum = idx + 1
    const localEnv: Record<string, unknown> = {
      ...globalEnv,
      [loopVar]: val,
      [`${arrayName}[${loopVar}]`]: val,
      [`${arrayName}[${idx}]`]: val,
    }

    // Step 1: For loop header line
    steps.push({
      line: loopHeaderLine,
      title: `Loop: ${loopVar} = ${val} (${stepNum}/${arrayElements.length})`,
      detail: `Advancing loop pointer. Assigned variable ${loopVar} = ${val} at index [${idx}].`,
      kind: 'loop',
      environment: { ...localEnv },
      output: [...outputStream],
      currentVal: val,
      currentIndex: idx,
    })

    if (ifLine !== null) {
      // Evaluate condition
      let evalExprStr = ifCondition
        .replace(new RegExp(`\\b${arrayName}\\[${loopVar}\\]`, 'g'), String(val))
        .replace(new RegExp(`\\b${arrayName}\\[${idx}\\]`, 'g'), String(val))
        .replace(new RegExp(`\\b${loopVar}\\b`, 'g'), String(val))

      for (const [k, v] of Object.entries(globalEnv)) {
        if (typeof v === 'number' || typeof v === 'string') {
          evalExprStr = evalExprStr.replace(new RegExp(`\\b${k}\\b`, 'g'), String(v))
        }
      }

      const condResult = Boolean(safeEvaluate(evalExprStr, localEnv))

      // Step 2: If condition check line
      steps.push({
        line: ifLine,
        title: condResult ? `Condition Check (${evalExprStr}) ➔ True` : `Condition Check (${evalExprStr}) ➔ False`,
        detail: condResult
          ? `Evaluating (${evalExprStr}) ➔ True. Taking IF branch.`
          : `Evaluating (${evalExprStr}) ➔ False. Taking ELSE branch.`,
        kind: 'condition',
        environment: { ...localEnv },
        output: [...outputStream],
        currentVal: val,
        currentIndex: idx,
        conditionExpr: evalExprStr,
        conditionResult: condResult,
      })

      if (condResult) {
        // Execute True Branch Lines
        for (const stmt of trueBranchLines) {
          if (stmt.actionType === 'print') {
            const evaluatedOut = safeEvaluate(stmt.expr, localEnv)
            const outStr = String(evaluatedOut)
            outputStream.push(outStr)
            printedValues.push(evaluatedOut as number | string)

            tableRows.push({
              step: stepNum,
              val: val,
              expr: evalExprStr,
              cond: true,
              action: stmt.text,
              output: outStr,
            })

            steps.push({
              line: stmt.line,
              title: `Execute: ${stmt.text}`,
              detail: `Evaluated (${stmt.expr}) ➔ ${outStr}. Emitted to console buffer.`,
              kind: 'output',
              environment: { ...localEnv },
              output: [...outputStream],
              currentVal: val,
              currentIndex: idx,
              conditionExpr: evalExprStr,
              conditionResult: true,
              actionText: stmt.text,
              outputVal: outStr,
            })
          } else {
            steps.push({
              line: stmt.line,
              title: `Execute: ${stmt.text}`,
              detail: `Executing line ${stmt.line}: ${stmt.text}`,
              kind: 'update',
              environment: { ...localEnv },
              output: [...outputStream],
              currentVal: val,
              currentIndex: idx,
            })
          }
        }
      } else {
        // If there is an else line, step onto else: line
        if (elseLine !== null) {
          steps.push({
            line: elseLine,
            title: `Else Branch: Divert on False`,
            detail: `Condition was false. Diverting to else block on line ${elseLine}.`,
            kind: 'condition',
            environment: { ...localEnv },
            output: [...outputStream],
            currentVal: val,
            currentIndex: idx,
            conditionExpr: evalExprStr,
            conditionResult: false,
          })
        }

        // Execute False / Else Branch Lines
        for (const stmt of falseBranchLines) {
          if (stmt.actionType === 'print') {
            const evaluatedOut = safeEvaluate(stmt.expr, localEnv)
            const outStr = String(evaluatedOut)
            outputStream.push(outStr)
            printedValues.push(evaluatedOut as number | string)

            tableRows.push({
              step: stepNum,
              val: val,
              expr: evalExprStr,
              cond: false,
              action: stmt.text,
              output: outStr,
            })

            steps.push({
              line: stmt.line,
              title: `Execute: ${stmt.text}`,
              detail: `Evaluated (${stmt.expr}) ➔ ${outStr}. Emitted to console buffer.`,
              kind: 'output',
              environment: { ...localEnv },
              output: [...outputStream],
              currentVal: val,
              currentIndex: idx,
              conditionExpr: evalExprStr,
              conditionResult: false,
              actionText: stmt.text,
              outputVal: outStr,
            })
          } else {
            steps.push({
              line: stmt.line,
              title: `Execute: ${stmt.text}`,
              detail: `Executing line ${stmt.line}: ${stmt.text}`,
              kind: 'update',
              environment: { ...localEnv },
              output: [...outputStream],
              currentVal: val,
              currentIndex: idx,
            })
          }
        }
      }
    } else {
      // No if statement, execute default loop body lines
      for (const stmt of defaultLoopBodyLines) {
        if (stmt.actionType === 'print') {
          const evaluatedOut = safeEvaluate(stmt.expr, localEnv)
          const outStr = String(evaluatedOut)
          outputStream.push(outStr)
          printedValues.push(evaluatedOut as number | string)

          tableRows.push({
            step: stepNum,
            val: val,
            expr: `${loopVar} = ${val}`,
            cond: true,
            action: stmt.text,
            output: outStr,
          })

          steps.push({
            line: stmt.line,
            title: `Execute: ${stmt.text}`,
            detail: `Evaluated (${stmt.expr}) ➔ ${outStr}. Emitted to console buffer.`,
            kind: 'output',
            environment: { ...localEnv },
            output: [...outputStream],
            currentVal: val,
            currentIndex: idx,
            conditionResult: true,
            actionText: stmt.text,
            outputVal: outStr,
          })
        }
      }
    }
  })

  return {
    arrayName,
    arrayType,
    arrayElements,
    loopVar,
    conditionPattern: ifLine !== null ? ifCondition : 'true',
    actionPattern: trueBranchLines[0]?.text || actionPattern,
    steps,
    tableRows,
    printedValues,
    isFunctionCode: false,
  }
}

function renderSyntaxToken(text: string, language: Language) {
  const keywordsPython = ['def', 'for', 'in', 'if', 'else', 'elif', 'while', 'return', 'import', 'from', 'as', 'True', 'False', 'None', 'print', 'len', 'range']
  const keywordsJS = ['const', 'let', 'var', 'function', 'for', 'if', 'else', 'while', 'return', 'import', 'export', 'true', 'false', 'null', 'undefined', 'console', 'log', 'break']
  const keywordsCPP = ['int', 'float', 'double', 'bool', 'char', 'void', 'for', 'if', 'else', 'while', 'return', 'using', 'namespace', 'cout', 'endl', '#include', 'std', 'vector']
  const keywordsJava = ['public', 'class', 'static', 'void', 'main', 'int', 'boolean', 'double', 'float', 'String', 'for', 'if', 'else', 'while', 'return', 'System', 'out', 'println']

  const keywords = language === 'Python' ? keywordsPython : language === 'JavaScript' ? keywordsJS : language === 'C++' ? keywordsCPP : keywordsJava

  return text.split('\n').map((lineText, lineIdx) => {
    if (!lineText) return <div key={lineIdx} style={{ height: '24px' }}>&nbsp;</div>

    const parts: React.ReactNode[] = []
    let cursor = 0
    const regex = /(".*?"|'.*?'|\/\/.*$|#.*$|\b\d+(\.\d+)?\b|\b[A-Za-z_]\w*\b|[+\-*/%=><!&|]+)/g
    let match: RegExpExecArray | null

    while ((match = regex.exec(lineText)) !== null) {
      if (match.index > cursor) {
        parts.push(lineText.substring(cursor, match.index))
      }
      const token = match[0]
      if (token.startsWith('//') || token.startsWith('#')) {
        parts.push(<span key={match.index} className="token-comment">{token}</span>)
      } else if (token.startsWith('"') || token.startsWith("'")) {
        parts.push(<span key={match.index} className="token-string">{token}</span>)
      } else if (/^-?\d+(\.\d+)?$/.test(token)) {
        parts.push(<span key={match.index} className="token-number">{token}</span>)
      } else if (keywords.includes(token)) {
        parts.push(<span key={match.index} className="token-keyword">{token}</span>)
      } else if (/^[+\-*/%=><!&|]+$/.test(token)) {
        parts.push(<span key={match.index} className="token-operator">{token}</span>)
      } else {
        parts.push(token)
      }
      cursor = regex.lastIndex
    }

    if (cursor < lineText.length) {
      parts.push(lineText.substring(cursor))
    }

    return <div key={lineIdx} style={{ height: '24px', lineHeight: '24px' }}>{parts}</div>
  })
}

function CodeFlow() {
  const [language, setLanguage] = useState<Language>('Python')
  const [code, setCode] = useState(samples[0].code)
  const [traceData, setTraceData] = useState<TraceAnalysis>(() => parseCustomCode(samples[0].code, 'Python'))
  const [stepIndex, setStepIndex] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(1)
  const [activeTab, setActiveTab] = useState<'visual' | 'memory' | 'flowchart' | 'scope' | 'stdout'>('visual')
  const [activeVisualMode, setActiveVisualMode] = useState<'pipeline' | 'flowchart' | 'matrix'>('pipeline')
  const [copied, setCopied] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [editorScrollTop, setEditorScrollTop] = useState(0)
  const [compiledFlash, setCompiledFlash] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)

  const { steps, arrayName, arrayType, arrayElements, loopVar, conditionPattern, actionPattern, tableRows, printedValues } = traceData
  const currentStep = steps[stepIndex] ?? steps[0]

  const runAnalysis = useCallback(() => {
    const analysis = parseCustomCode(code, language)
    setTraceData(analysis)
    setStepIndex(0)
    setIsPlaying(false)
    setDirty(false)
    setCompiledFlash(true)
    window.setTimeout(() => setCompiledFlash(false), 2000)
  }, [code, language])

  // Auto-trace with debounce whenever code changes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const analysis = parseCustomCode(code, language)
      setTraceData(analysis)
      setDirty(false)
    }, 450)
    return () => window.clearTimeout(timer)
  }, [code, language])

  useEffect(() => {
    if (!isPlaying) return
    const intervalTime = 1000 / speedMultiplier
    const timer = window.setInterval(() => {
      setStepIndex((current) => {
        if (current >= steps.length - 1) {
          setIsPlaying(false)
          return current
        }
        return current + 1
      })
    }, intervalTime)
    return () => window.clearInterval(timer)
  }, [isPlaying, steps.length, speedMultiplier])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        runAnalysis()
      }
      if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault()
        setStepIndex((val) => Math.min(val + 1, steps.length - 1))
      }
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault()
        setStepIndex((val) => Math.max(val - 1, 0))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [runAnalysis, steps.length])

  const chooseSample = (sample: Sample) => {
    setLanguage(sample.language)
    setCode(sample.code)
    const analysis = parseCustomCode(sample.code, sample.language)
    setTraceData(analysis)
    setStepIndex(0)
    setIsPlaying(false)
    setDirty(false)
    if (textareaRef.current) {
      textareaRef.current.scrollTop = 0
      textareaRef.current.scrollLeft = 0
    }
    setEditorScrollTop(0)
  }

  const copyCode = async () => {
    await navigator.clipboard.writeText(code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  const detectLanguage = (fileName: string): Language | null => {
    if (fileName.endsWith('.py')) return 'Python'
    if (fileName.endsWith('.js') || fileName.endsWith('.ts')) return 'JavaScript'
    if (fileName.endsWith('.cpp') || fileName.endsWith('.cc')) return 'C++'
    if (fileName.endsWith('.java')) return 'Java'
    return null
  }

  const uploadFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const content = String(reader.result ?? '')
      const detected = detectLanguage(file.name) ?? language
      setLanguage(detected)
      setCode(content)
      const analysis = parseCustomCode(content, detected)
      setTraceData(analysis)
      setStepIndex(0)
      setDirty(false)
      if (textareaRef.current) {
        textareaRef.current.scrollTop = 0
      }
      setEditorScrollTop(0)
    }
    reader.readAsText(file)
    event.target.value = ''
  }

  const lineNumbers = useMemo(() => {
    const count = code.split('\n').length
    return Array.from({ length: Math.max(count, 1) }, (_, i) => i + 1)
  }, [code])

  const progress = steps.length > 1 ? (stepIndex / (steps.length - 1)) * 100 : 0

  const handleEditorScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    const top = e.currentTarget.scrollTop
    const left = e.currentTarget.scrollLeft
    setEditorScrollTop(top)
    if (overlayRef.current) {
      overlayRef.current.scrollTop = top
      overlayRef.current.scrollLeft = left
    }
  }

  const handleKeyDownInEditor = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const textarea = e.currentTarget
      const start = textarea.selectionStart
      const end = textarea.selectionEnd
      const val = textarea.value
      const newVal = val.substring(0, start) + '    ' + val.substring(end)
      setCode(newVal)
      setDirty(true)
      requestAnimationFrame(() => {
        textarea.selectionStart = textarea.selectionEnd = start + 4
      })
    }
  }

  const currentVal = currentStep?.currentVal ?? arrayElements[0] ?? 0
  const activeArrIndex = currentStep?.currentIndex ?? (arrayElements.indexOf(currentVal) !== -1 ? arrayElements.indexOf(currentVal) : 0)
  const isCondMet = currentStep?.conditionResult ?? Boolean(safeEvaluate(conditionPattern.replace(new RegExp(`\\b${loopVar}\\b`, 'g'), String(currentVal)), {}))

  // Find max numeric value for scaling matrix bars
  const maxArrayVal = useMemo(() => {
    const nums = arrayElements.map((v) => Number(v)).filter((v) => !isNaN(v))
    return nums.length > 0 ? Math.max(...nums, 1) : 10
  }, [arrayElements])

  // Dynamic Flowchart Node List
  const flowchartNodes = currentStep.isRecursion
    ? [
        { id: 'start', label: '1. Program Entry', kind: 'start', icon: Cpu, color: '#94a3b8' },
        { id: 'call', label: `2. Call ${arrayName}(n)`, kind: 'call', icon: Code2, color: '#38bdf8' },
        { id: 'function', label: `3. Enter Frame (Depth ${currentStep.recursionDepth || 1})`, kind: 'function', icon: Layers3, color: '#c084fc' },
        { id: 'condition', label: `4. Base Check (${conditionPattern})`, kind: 'condition', icon: GitFork, color: '#fbbf24' },
        { id: 'return', label: '5. Return / Unwind', kind: 'return', icon: RotateCcw, color: '#34d399' },
        { id: 'output', label: '6. Console StdOut', kind: 'output', icon: Terminal, color: '#38bdf8' },
      ]
    : [
        { id: 'start', label: '1. Program Entry', kind: 'start', icon: Cpu, color: '#94a3b8' },
        { id: 'declare', label: `2. Declare ${arrayName}`, kind: 'declare', icon: Braces, color: '#38bdf8' },
        { id: 'loop', label: `3. Loop ${loopVar} in ${arrayName}`, kind: 'loop', icon: RotateCcw, color: '#c084fc' },
        { id: 'condition', label: `4. Check ${conditionPattern}`, kind: 'condition', icon: GitFork, color: '#fbbf24' },
        { id: 'output', label: `5. Execute ${actionPattern}`, kind: 'output', icon: Terminal, color: '#34d399' },
      ]

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="CodeFlow Home">
          <span className="brand-mark"><Activity size={20} strokeWidth={2.4} /></span>
          <span>Code<span>Flow</span></span>
        </a>
        <nav className="topnav" aria-label="Primary Navigation">
          <a href="#workspace">Visualizer</a>
          <a href="#examples">Examples</a>
          <a href="#how-it-works">Architecture</a>
        </nav>
        <div className="top-actions">
          <div className="engine-badge">
            <span className="engine-dot" />
            <span>Interactive Tracing Active</span>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="intro">
          <div>
            <div className="eyebrow"><Sparkles size={14} /> Interactive Visual Engine</div>
            <h1>See your code <em>think.</em></h1>
            <p>Paste or edit any program below, compile, and watch the dynamic visual pipeline, interactive flowchart, and memory registers update in real time with your code's numbers.</p>
          </div>
        </section>

        <section className="workspace" id="workspace">
          {/* Left Panel: Source Editor */}
          <div className="panel editor-panel">
            <div className="panel-header">
              <div className="panel-title">
                <FileCode2 size={18} />
                <span>Source Editor</span>
                <span className={`save-state ${dirty ? 'dirty' : ''}`}>{dirty ? 'Uncompiled' : 'TRACED'}</span>
              </div>
              <div className="editor-actions">
                <button onClick={() => fileInputRef.current?.click()} title="Upload code file">
                  <Upload size={14} /> Import
                </button>
                <input ref={fileInputRef} type="file" accept=".py,.js,.ts,.cpp,.cc,.java,.txt" hidden onChange={uploadFile} />
                <button onClick={copyCode} title="Copy code snippet">
                  {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            <div className="editor-tabbar">
              <div className="file-tab">
                <span className={`lang-dot lang-${language.toLowerCase().replace('+', 'p')}`} />
                main.{language === 'Python' ? 'py' : language === 'JavaScript' ? 'js' : language === 'C++' ? 'cpp' : 'java'}
              </div>
              <label className="language-select">
                <span>LANGUAGE</span>
                <select
                  value={language}
                  onChange={(e) => {
                    setLanguage(e.target.value as Language)
                    setDirty(true)
                  }}
                >
                  <option>Python</option>
                  <option>JavaScript</option>
                  <option>C++</option>
                  <option>Java</option>
                </select>
                <ChevronDown size={14} />
              </label>
            </div>

            {/* Syntax Editor Container with Pixel-Perfect Line 1 Alignment */}
            <div className="code-editor-container">
              <div className="line-gutter" aria-hidden="true">
                <div className="line-gutter-inner" style={{ transform: `translateY(-${editorScrollTop}px)` }}>
                  {lineNumbers.map((line) => (
                    <span key={line} className={currentStep?.line === line ? 'active' : ''}>
                      {currentStep?.line === line && <i />}
                      {line}
                    </span>
                  ))}
                </div>
              </div>

              <div className="editor-wrapper">
                {currentStep?.line ? (
                  <div
                    className="active-line-highlight"
                    style={{ top: `${16 + (currentStep.line - 1) * 24 - editorScrollTop}px` }}
                  />
                ) : null}

                <div className="syntax-overlay" ref={overlayRef} aria-hidden="true">
                  {renderSyntaxToken(code, language)}
                </div>
                <textarea
                  ref={textareaRef}
                  className="code-editor-textarea"
                  aria-label="Code editor"
                  value={code}
                  spellCheck={false}
                  onChange={(e) => {
                    setCode(e.target.value)
                    setDirty(true)
                  }}
                  onKeyDown={handleKeyDownInEditor}
                  onScroll={handleEditorScroll}
                />
              </div>
            </div>

            <div className="editor-footer">
              <div className="editor-footer-left">
                <span className="status-ok"><Circle size={7} fill="currentColor" /> {lineNumbers.length} Lines</span>
                <span>UTF-8</span>
                <span>Spaces: 4</span>
              </div>
              <span className="shortcut"><Sparkles size={11} /> ⌘ + Enter to Compile</span>
            </div>

            <div className="analyze-row">
              <button className="compile-button" onClick={runAnalysis} title="Click to compile and visualize code">
                <Play size={18} fill="currentColor" />
                <span>Compile & Visualize Code</span>
                <span className="key-badge">⌘ ↵</span>
              </button>
              {compiledFlash ? (
                <div className="compile-badge-success">
                  <Check size={16} /> Code Compiled & Visualized!
                </div>
              ) : (
                <p>
                  <span>Universal Engine.</span> Auto-parses custom code, lists, ranges, arrays, and loops into live visuals.
                </p>
              )}
            </div>
          </div>

          {/* Right Panel: Execution Visualizer Stage */}
          <div className="panel visualizer-panel">
            <div className="panel-header visualizer-heading">
              <div className="panel-title">
                <Layers3 size={18} />
                <span>Execution Visualizer Stage</span>
              </div>
              <div className="step-count">
                STEP <strong>{String(stepIndex).padStart(2, '0')}</strong> / {String(Math.max(steps.length - 1, 0)).padStart(2, '0')}
              </div>
            </div>

            {/* Navigation Tabs Header */}
            <div className="visualizer-nav">
              <div className="visual-tabs">
                <button
                  className={`tab-btn ${activeTab === 'visual' ? 'active' : ''}`}
                  onClick={() => setActiveTab('visual')}
                >
                  <Sparkles size={15} /> Visual Diagram
                </button>
                <button
                  className={`tab-btn ${activeTab === 'memory' ? 'active' : ''}`}
                  onClick={() => setActiveTab('memory')}
                >
                  <Braces size={15} /> Memory & Data Structures
                </button>
                <button
                  className={`tab-btn ${activeTab === 'flowchart' ? 'active' : ''}`}
                  onClick={() => setActiveTab('flowchart')}
                >
                  <Gauge size={15} /> Flowchart Diagram
                </button>
                <button
                  className={`tab-btn ${activeTab === 'scope' ? 'active' : ''}`}
                  onClick={() => setActiveTab('scope')}
                >
                  <Code2 size={15} /> Call Scope
                </button>
                <button
                  className={`tab-btn ${activeTab === 'stdout' ? 'active' : ''}`}
                  onClick={() => setActiveTab('stdout')}
                >
                  <Terminal size={15} /> StdOut Stream
                </button>
              </div>

              {/* Speed Controls */}
              <div className="speed-controls" title="Speed multiplier">
                {[0.5, 1, 2, 4].map((spd) => (
                  <button
                    key={spd}
                    className={`speed-btn ${speedMultiplier === spd ? 'active' : ''}`}
                    onClick={() => setSpeedMultiplier(spd)}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            </div>

            {/* Visual Stage Container */}
            <div className="visual-stage-container">
              {/* TAB: DYNAMIC VISUAL DIAGRAM CANVAS */}
              {activeTab === 'visual' && (
                <div className="visual-stage-card">
                  {/* Visual Header & Mode Switcher */}
                  <div className="visual-header-row">
                    <div className="visual-title-box">
                      <span className="visual-tag"><Cpu size={12} /> LIVE DYNAMIC VISUAL ENGINE</span>
                      <strong className="visual-heading">
                        Step {stepIndex}: {currentStep.title} (Line {currentStep.line})
                      </strong>
                    </div>

                    <div className="visual-subtab-group">
                      <button
                        className={`visual-subtab-btn ${activeVisualMode === 'pipeline' ? 'active' : ''}`}
                        onClick={() => setActiveVisualMode('pipeline')}
                      >
                        <Zap size={13} /> Pipeline & ALU
                      </button>
                      <button
                        className={`visual-subtab-btn ${activeVisualMode === 'flowchart' ? 'active' : ''}`}
                        onClick={() => setActiveVisualMode('flowchart')}
                      >
                        <GitFork size={13} /> Logic Flowchart
                      </button>
                      <button
                        className={`visual-subtab-btn ${activeVisualMode === 'matrix' ? 'active' : ''}`}
                        onClick={() => setActiveVisualMode('matrix')}
                      >
                        <BarChart3 size={13} /> Value Matrix
                      </button>
                    </div>
                  </div>

                  {/* SUB-VIEW 1: LIVE HARDWARE & ALU PIPELINE BLUEPRINT */}
                  {activeVisualMode === 'pipeline' && (
                    <div className="pipeline-blueprint">
                      {/* Section 1: Memory Array Buffer with Numbers */}
                      <div className="blueprint-card memory-bank-card">
                        <div className="blueprint-card-header">
                          <div className="blueprint-card-title">
                            <Database size={15} />
                            <span>ARRAY MEMORY BUFFER • <strong>{arrayName} ({arrayType})</strong></span>
                          </div>
                          <span className="blueprint-badge">{arrayElements.length} Elements Allocated</span>
                        </div>

                        <div className="memory-bus-row">
                          {arrayElements.map((val, idx) => {
                            const isActive = idx === activeArrIndex
                            const isProcessed = idx < activeArrIndex
                            const numVal = Number(val)
                            return (
                              <div key={idx} className={`memory-cell-unit ${isActive ? 'active' : ''} ${isProcessed ? 'processed' : ''}`}>
                                {isActive && (
                                  <div className="cell-bus-pointer">
                                    <span className="bus-ptr-text">{loopVar}</span>
                                    <ArrowDown size={14} className="bus-ptr-arrow" />
                                  </div>
                                )}
                                <div className="memory-cell-box">
                                  <span className="cell-addr-tag">[{idx}]</span>
                                  <strong className="cell-number-val">{val}</strong>
                                  <span className="cell-type-sub">{isNaN(numVal) ? 'str' : 'int'}</span>
                                </div>
                                {isActive && <div className="cell-glow-pulse" />}
                              </div>
                            )
                          })}
                        </div>
                      </div>

                      {/* Section 2: Data Bus Flow connecting Memory to CPU */}
                      <div className="data-bus-connector">
                        <div className="bus-line-track">
                          <div className="bus-packet-glow" />
                        </div>
                        <div className="bus-data-pill">
                          <Binary size={12} />
                          <span>Bus Transfer: {loopVar} = <strong>{currentVal}</strong> (index [{activeArrIndex}])</span>
                        </div>
                        <div className="bus-line-track">
                          <div className="bus-packet-glow" />
                        </div>
                      </div>

                      {/* Section 3: CPU Processing Core & ALU Comparator */}
                      <div className="blueprint-grid-row">
                        {/* CPU Register Card */}
                        <div className="blueprint-card cpu-register-card">
                          <div className="blueprint-card-header">
                            <div className="blueprint-card-title">
                              <Cpu size={15} />
                              <span>CPU REGISTERS</span>
                            </div>
                            <span className="blueprint-badge">Cycle {stepIndex + 1}</span>
                          </div>

                          <div className="registers-stack">
                            <div className="register-row">
                              <span className="reg-name">REG_VAL ({loopVar})</span>
                              <strong className="reg-val-highlight">{currentVal}</strong>
                            </div>
                            <div className="register-row">
                              <span className="reg-name">PTR_IDX</span>
                              <span className="reg-val">[{activeArrIndex}] / [{arrayElements.length - 1}]</span>
                            </div>
                            <div className="register-row">
                              <span className="reg-name">PROG_CTR</span>
                              <span className="reg-val">Line {currentStep.line}</span>
                            </div>
                          </div>
                        </div>

                        {/* ALU Condition Comparator Card */}
                        <div className={`blueprint-card alu-card ${isCondMet ? 'alu-passed' : 'alu-failed'}`}>
                          <div className="blueprint-card-header">
                            <div className="blueprint-card-title">
                              <Zap size={15} />
                              <span>ALU CONDITION EVALUATOR</span>
                            </div>
                            <div className={`alu-status-badge ${isCondMet ? 'true' : 'false'}`}>
                              {isCondMet ? <Check size={13} strokeWidth={3} /> : <X size={13} strokeWidth={3} />}
                              <span>{isCondMet ? 'PASSED (TRUE)' : 'FILTERED (FALSE)'}</span>
                            </div>
                          </div>

                          <div className="alu-calculation-board">
                            <div className="alu-formula-label">Expression: <code>{conditionPattern}</code></div>
                            <div className="alu-evaluation-box">
                              <div className="alu-eval-step">
                                <span className="alu-operand-chip">{currentVal}</span>
                                <span className="alu-op-text">{conditionPattern.replace(new RegExp(`\\b${loopVar}\\b`, 'g'), '').trim() || '➔ test'}</span>
                              </div>
                              <ArrowRight size={16} className="alu-arrow" />
                              <div className="alu-result-chip">
                                <strong>{currentStep.conditionExpr || `${currentVal}`}</strong>
                                <span className={`alu-bool-tag ${isCondMet ? 'true' : 'false'}`}>
                                  ➔ {isCondMet ? 'True' : 'False'}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Section 4: Branch Routing Gate & StdOut Output Bus */}
                      <div className="blueprint-card branch-gate-card">
                        <div className="blueprint-card-header">
                          <div className="blueprint-card-title">
                            <GitBranch size={15} />
                            <span>BRANCH MULTIPLEXER & CONSOLE STREAM</span>
                          </div>
                          <span className="blueprint-badge">{printedValues.length} Values Emitted</span>
                        </div>

                        <div className="branch-split-view">
                          {/* Branch 1: True / Output stream */}
                          <div className={`branch-lane lane-true ${isCondMet ? 'lane-active' : ''}`}>
                            <div className="lane-header">
                              <span className="lane-dot green" />
                              <strong className="lane-title">TRUE BRANCH ➔ Execute {actionPattern}</strong>
                              {isCondMet && <span className="lane-active-tag">ROUTE TAKEN</span>}
                            </div>
                            <div className="lane-body">
                              <p className="lane-desc">Active value <strong>{currentVal}</strong> streamed to console buffer.</p>
                              <div className="output-stream-chips">
                                {currentStep.output.length > 0 ? (
                                  currentStep.output.map((outVal, idx) => (
                                    <div key={idx} className={`output-number-chip ${idx === currentStep.output.length - 1 && isCondMet ? 'chip-new' : ''}`}>
                                      <Terminal size={12} />
                                      <span>{outVal}</span>
                                    </div>
                                  ))
                                ) : (
                                  <div className="output-empty-tag">Buffer Empty</div>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Branch 2: False / Skip */}
                          <div className={`branch-lane lane-false ${!isCondMet ? 'lane-active' : ''}`}>
                            <div className="lane-header">
                              <span className="lane-dot red" />
                              <strong className="lane-title">FALSE BRANCH ➔ Bypass Output</strong>
                              {!isCondMet && <span className="lane-active-tag">ROUTE TAKEN</span>}
                            </div>
                            <div className="lane-body">
                              <p className="lane-desc">Value <strong>{currentVal}</strong> failed condition — skipping print and advancing to index <strong>[{activeArrIndex + 1}]</strong>.</p>
                              <div className="bypass-flow-pill">
                                <RotateCcw size={13} />
                                <span>Cycle Next Element</span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* SUB-VIEW 2: DYNAMIC INTERACTIVE FLOWCHART */}
                  {activeVisualMode === 'flowchart' && (
                    <div className="flowchart-interactive-view">
                      <div className="flow-graph-canvas">
                        {/* Node 1: Entry */}
                        <div className={`flow-chart-node ${currentStep.kind === 'start' ? 'active-node' : ''}`}>
                          <div className="flow-node-header">
                            <Cpu size={14} />
                            <span>1. PROGRAM ENTRY</span>
                          </div>
                          <div className="flow-node-content">
                            <code>Start Scope</code>
                          </div>
                        </div>

                        <div className="flow-arrow-connector">
                          <ArrowDown size={18} />
                        </div>

                        {/* Node 2: Array Declaration */}
                        <div className={`flow-chart-node ${currentStep.kind === 'start' ? 'active-node' : 'completed-node'}`}>
                          <div className="flow-node-header">
                            <Database size={14} />
                            <span>2. ALLOCATE DATA ARRAY</span>
                          </div>
                          <div className="flow-node-content">
                            <strong>{arrayName} = [{arrayElements.join(', ')}]</strong>
                            <small>Allocated {arrayElements.length} numbers in memory</small>
                          </div>
                        </div>

                        <div className="flow-arrow-connector">
                          <ArrowDown size={18} />
                        </div>

                        {/* Node 3: Loop Iteration */}
                        <div className={`flow-chart-node ${currentStep.kind === 'loop' ? 'active-node' : ''}`}>
                          <div className="flow-node-header">
                            <RotateCcw size={14} />
                            <span>3. FOR-LOOP ITERATION</span>
                            <span className="flow-step-tag">[{activeArrIndex + 1}/{arrayElements.length}]</span>
                          </div>
                          <div className="flow-node-content">
                            <code>for {loopVar} in {arrayName}</code>
                            <div className="flow-current-val-box">
                              Current: <strong>{loopVar} = {currentVal}</strong> (index [{activeArrIndex}])
                            </div>
                          </div>
                        </div>

                        <div className="flow-arrow-connector">
                          <ArrowDown size={18} />
                        </div>

                        {/* Node 4: Condition Decision Diamond */}
                        <div className={`flow-diamond-node ${currentStep.kind === 'condition' ? 'active-node' : ''} ${isCondMet ? 'diamond-true' : 'diamond-false'}`}>
                          <div className="diamond-header">
                            <GitFork size={14} />
                            <span>4. CONDITION DECISION</span>
                          </div>
                          <div className="diamond-content">
                            <code>if {conditionPattern}:</code>
                            <div className="diamond-eval-val">
                              {currentStep.conditionExpr || `${currentVal}`} ➔ <strong>{isCondMet ? 'TRUE' : 'FALSE'}</strong>
                            </div>
                          </div>
                        </div>

                        {/* Branches Split */}
                        <div className="flow-branches-row">
                          {/* Left Branch: True Action */}
                          <div className={`flow-branch-col ${isCondMet ? 'branch-selected' : 'branch-dim'}`}>
                            <div className="branch-label-tag true">TRUE PATH</div>
                            <div className={`flow-chart-node ${currentStep.kind === 'output' ? 'active-node' : ''}`}>
                              <div className="flow-node-header">
                                <Terminal size={14} />
                                <span>5A. OUTPUT VALUE</span>
                              </div>
                              <div className="flow-node-content">
                                <code>{actionPattern}</code>
                                <div className="flow-emitted-badge">
                                  Emitted: <strong>{currentVal}</strong>
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Right Branch: False Skip */}
                          <div className={`flow-branch-col ${!isCondMet ? 'branch-selected' : 'branch-dim'}`}>
                            <div className="branch-label-tag false">FALSE PATH</div>
                            <div className="flow-chart-node">
                              <div className="flow-node-header">
                                <X size={14} />
                                <span>5B. BYPASS OUTPUT</span>
                              </div>
                              <div className="flow-node-content">
                                <span>Skip print for {currentVal}</span>
                                <small>Advance pointer</small>
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="flow-arrow-connector">
                          <ArrowDown size={18} />
                        </div>

                        {/* Node 6: Loop Step or End */}
                        <div className="flow-chart-node">
                          <div className="flow-node-header">
                            <Check size={14} />
                            <span>6. NEXT ELEMENT / RETURN</span>
                          </div>
                          <div className="flow-node-content">
                            <span>{activeArrIndex < arrayElements.length - 1 ? `Advance to index [${activeArrIndex + 1}]` : 'Loop Completed ➔ Program Return'}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* SUB-VIEW 3: MEMORY GRID & VALUE MATRIX BAR CHART */}
                  {activeVisualMode === 'matrix' && (
                    <div className="value-matrix-view">
                      {/* Interactive Bar Chart for Code Numbers */}
                      <div className="matrix-chart-card">
                        <div className="blueprint-card-header">
                          <div className="blueprint-card-title">
                            <BarChart3 size={15} />
                            <span>ARRAY NUMBERS COMPARATOR MATRIX</span>
                          </div>
                          <span className="blueprint-badge">Threshold / Test: <code>{conditionPattern}</code></span>
                        </div>

                        <div className="matrix-bars-container">
                          {arrayElements.map((val, idx) => {
                            const num = typeof val === 'number' ? val : parseFloat(String(val)) || 10
                            const heightPct = Math.max(18, Math.min(100, (Math.abs(num) / maxArrayVal) * 85))
                            const isCurrent = idx === activeArrIndex
                            const isPast = idx < activeArrIndex

                            // Evaluate this specific item
                            const testExpr = conditionPattern
                              .replace(new RegExp(`\\b${arrayName}\\[${loopVar}\\]`, 'g'), String(val))
                              .replace(new RegExp(`\\b${arrayName}\\[${idx}\\]`, 'g'), String(val))
                              .replace(new RegExp(`\\b${loopVar}\\b`, 'g'), String(val))
                            const thisItemPassed = Boolean(safeEvaluate(testExpr, { [loopVar]: val, [arrayName]: arrayElements }))

                            return (
                              <div key={idx} className={`matrix-bar-column ${isCurrent ? 'current-column' : ''} ${isPast ? 'past-column' : ''}`}>
                                <div className="bar-top-info">
                                  <strong className="bar-number-label">{val}</strong>
                                  {isPast && (
                                    <span className={`bar-status-icon ${thisItemPassed ? 'passed' : 'failed'}`}>
                                      {thisItemPassed ? <Check size={11} strokeWidth={3} /> : <X size={11} strokeWidth={3} />}
                                    </span>
                                  )}
                                  {isCurrent && <span className="bar-active-arrow"><ArrowDown size={14} /></span>}
                                </div>

                                <div className="bar-track-wrapper">
                                  <div
                                    className={`bar-fill ${isCurrent ? 'fill-current' : isPast ? (thisItemPassed ? 'fill-passed' : 'fill-failed') : 'fill-queued'}`}
                                    style={{ height: `${heightPct}%` }}
                                  >
                                    <span className="bar-fill-inner-val">{val}</span>
                                  </div>
                                </div>

                                <div className="bar-bottom-info">
                                  <span className="bar-idx-tag">[{idx}]</span>
                                  <span className="bar-var-tag">{isCurrent ? loopVar : ''}</span>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>

                      {/* Matrix Stats & Metrics Grid */}
                      <div className="matrix-stats-grid">
                        <div className="matrix-stat-card">
                          <div className="matrix-stat-title"><Zap size={13} /> Active Number</div>
                          <div className="matrix-stat-val cyan">{currentVal}</div>
                          <small>Index [{activeArrIndex}] • {loopVar}</small>
                        </div>
                        <div className="matrix-stat-card">
                          <div className="matrix-stat-title"><TrendingUp size={13} /> Acceptance Ratio</div>
                          <div className="matrix-stat-val green">
                            {printedValues.length} / {arrayElements.length}
                          </div>
                          <small>{Math.round((printedValues.length / (arrayElements.length || 1)) * 100)}% Matched Condition</small>
                        </div>
                        <div className="matrix-stat-card">
                          <div className="matrix-stat-title"><Terminal size={13} /> Streamed Values</div>
                          <div className="matrix-stat-val green">[{printedValues.join(', ')}]</div>
                          <small>Accumulated StdOut Buffer</small>
                        </div>
                        <div className="matrix-stat-card">
                          <div className="matrix-stat-title"><Server size={13} /> Total Elements</div>
                          <div className="matrix-stat-val">{arrayElements.length}</div>
                          <small>[{arrayElements.join(', ')}]</small>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 1: MEMORY & DATA STRUCTURES VIEW */}
              {activeTab === 'memory' && (
                <>
                  <div className="memory-stage-card">
                    <div className="memory-section-title">
                      <span>DATA STRUCTURE INSPECTOR</span>
                      <strong>{arrayName} ({arrayType})</strong>
                    </div>
                    <div className="array-inspector-cells">
                      {arrayElements.map((v, i) => {
                        const isActive = i === activeArrIndex
                        const isPassed = activeArrIndex > i
                        return (
                          <div key={i} className="array-item-wrapper">
                            {isActive && <div className="array-pointer-flag">{loopVar}</div>}
                            <div className={`array-box ${isActive ? 'active' : ''} ${isPassed ? 'passed' : ''}`}>
                              <span className="idx-tag">[{i}]</span>
                              <strong>{v}</strong>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  <div className="memory-stage-card">
                    <div className="memory-section-title">
                      <span>LIVE VARIABLE MEMORY STORE</span>
                      <strong>Active Scope</strong>
                    </div>
                    <div className="variable-store-grid">
                      {Object.entries(currentStep.environment).map(([k, v]) => (
                        <div key={k} className="variable-card-item">
                          <div className="variable-card-top">
                            <span className="variable-card-name">{k}</span>
                            <span className="variable-card-type">{Array.isArray(v) ? `array[${v.length}]` : typeof v}</span>
                          </div>
                          <div className="variable-card-val">
                            {Array.isArray(v) ? `[${v.join(', ')}]` : String(v)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* TAB 2: FLOWCHART DIAGRAM VIEW */}
              {activeTab === 'flowchart' && (
                <div className="flowchart-stage-card">
                  <div className="memory-section-title">
                    <span>CONTROL FLOWCHART GRAPH</span>
                    <strong>Execution Node Diagram</strong>
                  </div>

                  <div className="flowchart-nodes-grid">
                    {flowchartNodes.map((node, idx) => {
                      const isActive = currentStep?.kind === node.kind
                      const IconComp = node.icon
                      return (
                        <div key={node.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <div
                            className={`flow-node-item ${isActive ? 'active' : ''}`}
                            style={{ '--node-color': node.color } as React.CSSProperties}
                          >
                            <IconComp size={22} />
                            <span className="flow-node-label">{node.label}</span>
                          </div>
                          {idx < flowchartNodes.length - 1 && <ArrowRight className="flow-node-arrow" size={16} />}
                        </div>
                      )
                    })}
                  </div>

                  <div className="flow-detail-box">
                    <strong>Active Execution Step:</strong> Line {currentStep.line} ➔ {currentStep.title}<br />
                    <span>{currentStep.detail}</span>
                  </div>
                </div>
              )}

              {/* TAB 3: CALL SCOPE VIEW */}
              {activeTab === 'scope' && (
                <div className="scope-stage-card">
                  <div className="memory-section-title">
                    <span>CALL STACK & FUNCTION SCOPE</span>
                    <strong>Frame Hierarchy ({currentStep.callStack && currentStep.callStack.length > 0 ? `${currentStep.callStack.length} Stack Frames` : 'Main Frame'})</strong>
                  </div>

                  <div className="scope-frames-list">
                    {currentStep.callStack && currentStep.callStack.length > 0 ? (
                      [...currentStep.callStack].reverse().map((frame, idx) => {
                        const isTop = idx === 0
                        return (
                          <div key={idx} className={`scope-frame-box ${isTop ? 'active' : ''}`}>
                            <div className="scope-frame-left">
                              <Code2 size={20} />
                              <div>
                                <div className="scope-frame-title">
                                  {frame.functionName}({Object.entries(frame.args).map(([k, v]) => `${k}=${v}`).join(', ')})
                                </div>
                                <small style={{ color: '#8493a8', fontSize: '10px' }}>
                                  Stack Depth {frame.depth} • Line {frame.line}
                                  {frame.returnValue !== undefined ? ` • Returning: ${frame.returnValue}` : ''}
                                </small>
                              </div>
                            </div>
                            <div className="scope-frame-badge">
                              {isTop ? 'TOP OF STACK' : `DEPTH ${frame.depth}`}
                            </div>
                          </div>
                        )
                      })
                    ) : (
                      <div className="scope-frame-box active">
                        <div className="scope-frame-left">
                          <Code2 size={20} />
                          <div>
                            <div className="scope-frame-title">{language} Main Thread</div>
                            <small style={{ color: '#8493a8', fontSize: '10px' }}>Active Execution Frame • Line {currentStep.line}</small>
                          </div>
                        </div>
                        <div className="scope-frame-badge">ACTIVE FRAME</div>
                      </div>
                    )}

                    <div className="scope-frame-box">
                      <div className="scope-frame-left">
                        <Braces size={20} />
                        <div>
                          <div className="scope-frame-title">Global Program Scope</div>
                          <small style={{ color: '#8493a8', fontSize: '10px' }}>Allocated Scope Variables</small>
                        </div>
                      </div>
                      <div className="scope-vars-pills">
                        {currentStep.functionName ? (
                          <span className="scope-var-pill">function: {currentStep.functionName}</span>
                        ) : (
                          <span className="scope-var-pill">{arrayName}: [{arrayElements.join(', ')}]</span>
                        )}
                        <span className="scope-var-pill">{loopVar}: {currentVal}</span>
                        {currentStep.returnValue !== undefined && (
                          <span className="scope-var-pill" style={{ borderColor: 'var(--accent-emerald)', color: 'var(--accent-emerald)' }}>
                            returned: {String(currentStep.returnValue)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: STDOUT STREAM VIEW (Exact Screenshot Layout!) */}
              {activeTab === 'stdout' && (
                <>
                  {/* SECTION 1: STDOUT CONSOLE OUTPUT CARD */}
                  <div className="stdout-card">
                    <div className="stdout-card-left">
                      <div className="stdout-title">
                        <Check size={16} /> STDOUT CONSOLE OUTPUT
                      </div>
                      <div className="stdout-values-row">
                        {currentStep.output.length > 0 ? (
                          currentStep.output.map((val, idx) => (
                            <div key={idx} className="stdout-badge">
                              {val}
                            </div>
                          ))
                        ) : (
                          <div className="stdout-badge">-</div>
                        )}
                      </div>
                      <div className="stdout-desc">
                        Streamed value to terminal buffer: {currentStep.outputVal ?? (currentStep.output[currentStep.output.length - 1] ?? 'None')}
                      </div>
                    </div>

                    {/* Right side terminal graphic */}
                    <div className="stdout-graphic-right">
                      <div className="terminal-frame">
                        <div style={{ display: 'flex', gap: '4px', marginBottom: '8px' }}>
                          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ef4444' }} />
                          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#eab308' }} />
                          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#22c55e' }} />
                        </div>
                        <div className="terminal-line" />
                        <div className="terminal-check-badge">
                          <Check size={18} strokeWidth={3} />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* SECTION 2: OUTPUT VISUALIZATION PIPELINE */}
                  <div className="pipeline-section">
                    <div className="pipeline-section-title">OUTPUT VISUALIZATION</div>
                    <div className="pipeline-row">
                      {/* Card 1: Data Array */}
                      <div className="pipeline-card card-active">
                        <div className="pipeline-card-title">{arrayName}</div>
                        <div className="pipeline-card-subtitle">{arrayType}</div>
                        <div>
                          <div className="pipeline-array-cells">
                            {arrayElements.map((v, i) => (
                              <div key={i} className={`pipeline-cell ${i === activeArrIndex ? 'active' : ''}`}>
                                {v}
                              </div>
                            ))}
                          </div>
                          <div className="pipeline-array-indices">
                            {arrayElements.map((_, i) => (
                              <span key={i}>{i}</span>
                            ))}
                          </div>
                        </div>
                        <ArrowRight className="pipeline-arrow" size={16} />
                      </div>

                      {/* Card 2: Loop Iteration */}
                      <div className="pipeline-card">
                        <div className="pipeline-card-title">Loop Iteration</div>
                        <div className="pipeline-code">for {loopVar} in {arrayName}</div>
                        <div className="pipeline-state">
                          {loopVar} = {currentVal} (index {activeArrIndex})
                        </div>
                        <ArrowRight className="pipeline-arrow" size={16} />
                      </div>

                      {/* Card 3: Condition Check */}
                      <div className="pipeline-card">
                        <div className="pipeline-card-title">Condition Check</div>
                        <div className="pipeline-code">{conditionPattern}</div>
                        <div className="pipeline-state">{currentStep.conditionExpr ?? `${currentVal}`}</div>
                        <div className={`condition-badge ${isCondMet ? 'true' : 'false'}`}>
                          {isCondMet ? 'True' : 'False'}
                        </div>
                        <ArrowRight className="pipeline-arrow" size={16} />
                      </div>

                      {/* Card 4: Action */}
                      <div className="pipeline-card">
                        <div className="pipeline-card-title">Action</div>
                        <div className="pipeline-code">{actionPattern}</div>
                        <div className="pipeline-state" style={{ color: isCondMet ? '#34d399' : '#94a3b8' }}>
                          {isCondMet ? `Output: ${currentVal}` : 'Skipped'}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* SECTION 3: TRACE TABLE & SUMMARY */}
                  <div className="bottom-grid">
                    {/* Trace Table Card */}
                    <div className="trace-table-card">
                      <div className="trace-table-title">TRACE TABLE</div>
                      <table className="trace-table">
                        <thead>
                          <tr>
                            <th>Step</th>
                            <th>{loopVar} (current)</th>
                            <th>{conditionPattern}</th>
                            <th>Condition</th>
                            <th>Action</th>
                            <th>Output</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tableRows.map((row) => {
                            const isCurrentRow = row.val === currentVal
                            return (
                              <tr key={row.step} className={isCurrentRow ? 'row-active' : ''}>
                                <td>{row.step}</td>
                                <td>{row.val}</td>
                                <td>{row.expr}</td>
                                <td>
                                  {row.cond ? (
                                    <span className="badge-true"><Check size={13} /> True</span>
                                  ) : (
                                    <span className="badge-false"><X size={13} /> False</span>
                                  )}
                                </td>
                                <td>{row.action}</td>
                                <td>{row.output}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Summary Card */}
                    <div className="summary-card">
                      <div className="summary-title">SUMMARY</div>
                      <div className="summary-item">
                        <label>Total Iterations</label>
                        <span className="summary-val">{arrayElements.length}</span>
                      </div>
                      <div className="summary-item">
                        <label>Values Printed</label>
                        <span className="summary-val">{printedValues.length}</span>
                      </div>
                      <div className="summary-item">
                        <label>Final Output</label>
                        <span className="summary-val green">
                          [{printedValues.join(', ')}]
                        </span>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Playback Controls */}
            <div className="playback">
              <button
                onClick={() => { setStepIndex(0); setIsPlaying(false) }}
                disabled={stepIndex === 0}
                title="Restart"
              >
                <RotateCcw size={16} />
              </button>

              <button
                onClick={() => { setStepIndex((v) => Math.max(0, v - 1)); setIsPlaying(false) }}
                disabled={stepIndex === 0}
                title="Previous step"
              >
                <SkipBack size={17} />
              </button>

              <button
                className="play-button"
                onClick={() => {
                  if (stepIndex === steps.length - 1) setStepIndex(0)
                  setIsPlaying((v) => !v)
                }}
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
              </button>

              <button
                onClick={() => { setStepIndex((v) => Math.min(steps.length - 1, v + 1)); setIsPlaying(false) }}
                disabled={stepIndex === steps.length - 1}
                title="Next step"
              >
                <SkipForward size={17} />
              </button>

              <div
                className="progress-track"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  const pct = (e.clientX - rect.left) / rect.width
                  const newIdx = Math.round(pct * (steps.length - 1))
                  setStepIndex(Math.max(0, Math.min(steps.length - 1, newIdx)))
                }}
              >
                <span style={{ width: `${progress}%` }} />
              </div>
              <span className="progress-label">{Math.round(progress)}%</span>
            </div>
          </div>
        </section>

        {/* Examples Section */}
        <section className="examples" id="examples">
          <div className="section-heading">
            <div>
              <span>START WITH A PATTERN</span>
              <h2>Try another execution story</h2>
            </div>
            <p>Each example focuses on a different way data moves through a program.</p>
          </div>
          <div className="example-grid">
            {samples.map((sample, idx) => (
              <button
                key={sample.label}
                className={sample.code === code ? 'selected' : ''}
                onClick={() => chooseSample(sample)}
              >
                <div className="example-header">
                  <span className="example-number">0{idx + 1}</span>
                  <span className="example-lang">{sample.language}</span>
                </div>
                <div className="example-body">
                  <strong>{sample.label}</strong>
                  <p>{sample.description}</p>
                </div>
                <SkipForward size={16} />
              </button>
            ))}
          </div>
        </section>

        {/* Architecture Section */}
        <section className="how-it-works" id="how-it-works">
          <div>
            <div className="eyebrow"><Zap size={14} /> BUILT FOR UNDERSTANDING</div>
            <h2>From syntax to a mental model.</h2>
          </div>
          <div className="how-grid">
            <article>
              <span>1</span>
              <h3>Parse</h3>
              <p>Code is mapped into declarations, branches, loops, updates, and output.</p>
            </article>
            <article>
              <span>2</span>
              <h3>Trace</h3>
              <p>Each meaningful operation becomes a navigable snapshot of your program.</p>
            </article>
            <article>
              <span>3</span>
              <h3>Visualize</h3>
              <p>Memory, arrays, control flow, and console output stay synchronized.</p>
            </article>
          </div>
        </section>
      </main>

      <footer>
        <a className="brand" href="#top">
          <span className="brand-mark"><Activity size={18} /></span>
          <span>Code<span>Flow</span></span>
        </a>
        <p>Make execution visible.</p>
        <span>Browser-based semantic tracer</span>
      </footer>
    </div>
  )
}

export default CodeFlow
