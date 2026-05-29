import type { Node as SyntaxNode } from 'web-tree-sitter';
import { getChildByField, getNodeText } from '../tree-sitter-helpers';
import type { ExtractorContext, LanguageExtractor, VariableInfo } from '../tree-sitter-types';
import type { Node, NodeKind } from '../../types';

const OBJECT_DECLARATIONS = new Set([
  'codeunit_declaration',
  'table_declaration',
  'tableextension_declaration',
  'page_declaration',
  'pageextension_declaration',
  'pagecustomization_declaration',
  'report_declaration',
  'reportextension_declaration',
  'query_declaration',
  'xmlport_declaration',
  'permissionset_declaration',
  'permissionsetextension_declaration',
  'profile_declaration',
  'profileextension_declaration',
  'controladdin_declaration',
]);

const METHOD_DECLARATIONS = new Set([
  'procedure',
  'trigger_declaration',
  'event_declaration',
  'interface_procedure',
]);

const FIELD_DECLARATIONS = new Set([
  'field_declaration',
  'page_field',
  'key_declaration',
]);

const EXTENSION_OBJECT_TYPES = new Set([
  'tableextension_declaration',
  'pageextension_declaration',
  'reportextension_declaration',
  'enumextension_declaration',
  'pagecustomization_declaration',
  'permissionsetextension_declaration',
  'profileextension_declaration',
]);

const OBJECT_KEYWORDS: Record<string, string> = {
  codeunit_declaration: 'codeunit',
  table_declaration: 'table',
  tableextension_declaration: 'tableextension',
  page_declaration: 'page',
  pageextension_declaration: 'pageextension',
  pagecustomization_declaration: 'pagecustomization',
  report_declaration: 'report',
  reportextension_declaration: 'reportextension',
  query_declaration: 'query',
  xmlport_declaration: 'xmlport',
  enum_declaration: 'enum',
  enumextension_declaration: 'enumextension',
  interface_declaration: 'interface',
  permissionset_declaration: 'permissionset',
  permissionsetextension_declaration: 'permissionsetextension',
  profile_declaration: 'profile',
  profileextension_declaration: 'profileextension',
  controladdin_declaration: 'controladdin',
};

function cleanName(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function childText(node: SyntaxNode, field: string, source: string): string | null {
  const child = getChildByField(node, field);
  return child ? cleanName(getNodeText(child, source)) : null;
}

function nodeText(node: SyntaxNode | null, source: string): string | null {
  return node ? cleanName(getNodeText(node, source)) : null;
}

function findFirst(node: SyntaxNode, predicate: (n: SyntaxNode) => boolean): SyntaxNode | null {
  if (predicate(node)) return node;
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (!child) continue;
    const found = findFirst(child, predicate);
    if (found) return found;
  }
  return null;
}

function findAll(node: SyntaxNode, predicate: (n: SyntaxNode) => boolean, out: SyntaxNode[] = []): SyntaxNode[] {
  if (predicate(node)) out.push(node);
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child) findAll(child, predicate, out);
  }
  return out;
}

function attrContent(attrItem: SyntaxNode): SyntaxNode | null {
  return getChildByField(attrItem, 'attribute') ??
    attrItem.namedChildren.find((c) => c.type === 'attribute_content') ??
    null;
}

function attrName(attrItem: SyntaxNode, source: string): string | null {
  const content = attrContent(attrItem);
  if (!content) return null;
  const name = getChildByField(content, 'name') ??
    content.namedChildren.find((c) => c.type === 'identifier' || c.type === 'keyword_identifier');
  return name ? getNodeText(name, source) : null;
}

function precedingAttributes(node: SyntaxNode): SyntaxNode[] {
  const attrs: SyntaxNode[] = [];
  let sibling = node.previousNamedSibling;
  while (sibling?.type === 'attribute_item') {
    attrs.unshift(sibling);
    sibling = sibling.previousNamedSibling;
  }
  return attrs;
}

function eventSubscriberTarget(attrItem: SyntaxNode, source: string): { publisher: string; event: string } | null {
  if (attrName(attrItem, source) !== 'EventSubscriber') return null;
  const content = attrContent(attrItem);
  if (!content) return null;
  const args = findFirst(content, (n) => n.type === 'attribute_argument_list');
  if (!args) return null;
  const children = args.namedChildren;
  const publisherArg = children[1];
  const eventArg = children.find((c, index) => index >= 2 && c.type === 'string_literal');
  if (!publisherArg || !eventArg) return null;

  const publisher =
    nodeText(getChildByField(publisherArg, 'table_name'), source) ??
    nodeText(getChildByField(publisherArg, 'object_name'), source) ??
    nodeText(findFirst(publisherArg, (n) => n.type === 'quoted_identifier'), source) ??
    nodeText(findFirst(publisherArg, (n) => n.type === 'identifier'), source);
  const event = nodeText(eventArg, source);
  return publisher && event ? { publisher, event } : null;
}

function objectKind(nodeType: string): NodeKind {
  if (nodeType === 'interface_declaration') return 'interface';
  if (nodeType === 'enum_declaration' || nodeType === 'enumextension_declaration') return 'enum';
  return 'class';
}

function objectSignature(node: SyntaxNode, source: string): string {
  const keyword = OBJECT_KEYWORDS[node.type] ?? node.type.replace(/_declaration$/, '');
  const id = getChildByField(node, 'object_id');
  const name = getChildByField(node, 'object_name');
  const parts = [keyword];
  if (id) parts.push(getNodeText(id, source));
  if (name) parts.push(getNodeText(name, source));
  const base = getChildByField(node, 'base_object');
  if (base) parts.push('extends', getNodeText(base, source));
  return parts.join(' ');
}

function methodSignature(node: SyntaxNode, source: string): string | undefined {
  const params = getChildByField(node, 'parameters') ?? node.namedChildren.find((c) => c.type === 'parameter_list');
  const returnType = getChildByField(node, 'return_type');
  const parts: string[] = [];
  if (params) parts.push(getNodeText(params, source));
  if (returnType) parts.push(':', getNodeText(returnType, source));
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function fieldSignature(node: SyntaxNode, source: string): string | undefined {
  const type = getChildByField(node, 'type');
  const name = getChildByField(node, 'name');
  if (type && name) return `${getNodeText(type, source)} ${getNodeText(name, source)}`;
  return undefined;
}

function variableSignature(node: SyntaxNode, source: string, name: string): string | undefined {
  const type = getChildByField(node, 'type');
  if (!type) return undefined;
  return `${getNodeText(type, source)} ${name}`;
}

function visitChildren(node: SyntaxNode, ctx: ExtractorContext, skipTypes: Set<string> = new Set()): void {
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child && !skipTypes.has(child.type)) ctx.visitNode(child);
  }
}

function addExtendsAndImplements(node: SyntaxNode, source: string, symbol: Node, ctx: ExtractorContext): void {
  const base = getChildByField(node, 'base_object');
  if (base && EXTENSION_OBJECT_TYPES.has(node.type)) {
    ctx.addUnresolvedReference({
      fromNodeId: symbol.id,
      referenceName: cleanName(getNodeText(base, source)),
      referenceKind: 'extends',
      line: base.startPosition.row + 1,
      column: base.startPosition.column,
    });
  }

  const clauses = findAll(node, (n) => n.type === 'implements_clause');
  for (const clause of clauses) {
    for (const iface of clause.namedChildren) {
      if (iface.type !== 'identifier' && iface.type !== 'quoted_identifier') continue;
      ctx.addUnresolvedReference({
        fromNodeId: symbol.id,
        referenceName: cleanName(getNodeText(iface, source)),
        referenceKind: 'implements',
        line: iface.startPosition.row + 1,
        column: iface.startPosition.column,
      });
    }
  }
}

function handleObject(node: SyntaxNode, ctx: ExtractorContext): boolean {
  const source = ctx.source;
  const name = childText(node, 'object_name', source);
  if (!name) return true;
  const symbol = ctx.createNode(objectKind(node.type), name, node, {
    signature: objectSignature(node, source),
  });
  if (!symbol) return true;

  addExtendsAndImplements(node, source, symbol, ctx);
  ctx.pushScope(symbol.id);
  visitChildren(node, ctx);
  ctx.popScope();
  return true;
}

function handleMethod(node: SyntaxNode, ctx: ExtractorContext): boolean {
  const source = ctx.source;
  const name = childText(node, 'name', source);
  if (!name) return true;
  const attrs = precedingAttributes(node);
  const decorators = attrs
    .map((a) => {
      const name = attrName(a, source);
      const target = eventSubscriberTarget(a, source);
      return target ? `EventSubscriber:${target.publisher}::${target.event}` : name;
    })
    .filter((d): d is string => Boolean(d));
  const method = ctx.createNode('method', name, node, {
    signature: methodSignature(node, source),
    decorators: decorators.length > 0 ? decorators : undefined,
    visibility: node.text.includes('local procedure') || node.text.includes('local trigger') ? 'private' : undefined,
  });
  if (!method) return true;
  for (const decorator of decorators) {
    if (!decorator.startsWith('EventSubscriber:')) continue;
    ctx.addUnresolvedReference({
      fromNodeId: method.id,
      referenceName: decorator,
      referenceKind: 'references',
      line: node.startPosition.row + 1,
      column: node.startPosition.column,
    });
  }
  ctx.pushScope(method.id);
  visitChildren(node, ctx);
  ctx.popScope();
  return true;
}

function handleField(node: SyntaxNode, ctx: ExtractorContext): boolean {
  const name = childText(node, 'name', ctx.source);
  if (!name) return true;
  ctx.createNode('field', name, node, {
    signature: fieldSignature(node, ctx.source),
  });
  visitChildren(node, ctx);
  return true;
}

function handleVariable(node: SyntaxNode, ctx: ExtractorContext): boolean {
  for (const nameNode of node.namedChildren.filter((c) => c.type === 'identifier' || c.type === 'quoted_identifier')) {
    const name = cleanName(getNodeText(nameNode, ctx.source));
    ctx.createNode('variable', name, nameNode, {
      signature: variableSignature(node, ctx.source, name),
    });
  }
  return true;
}

function extractAlVariables(node: SyntaxNode, source: string): VariableInfo[] {
  return node.namedChildren
    .filter((c) => c.type === 'identifier' || c.type === 'quoted_identifier')
    .map((nameNode) => {
      const name = cleanName(getNodeText(nameNode, source));
      return {
        name,
        kind: 'variable',
        signature: variableSignature(node, source, name),
        positionNode: nameNode,
      };
    });
}

export const alExtractor: LanguageExtractor = {
  functionTypes: [],
  classTypes: [],
  methodTypes: [],
  interfaceTypes: [],
  structTypes: [],
  enumTypes: [],
  enumMemberTypes: ['enum_value_declaration'],
  typeAliasTypes: [],
  importTypes: ['using_statement'],
  callTypes: ['call_expression'],
  variableTypes: ['variable_declaration'],
  fieldTypes: [],
  nameField: 'name',
  bodyField: 'code_block',
  paramsField: 'parameters',
  returnField: 'return_type',
  packageTypes: ['namespace_declaration'],
  extractPackage: (node, source) => {
    const name = getChildByField(node, 'name') ?? node.namedChildren.find((c) => c.type === 'namespace_name');
    return name ? getNodeText(name, source).replace(/\s+/g, '') : null;
  },
  resolveName: (node, source) => {
    if (OBJECT_DECLARATIONS.has(node.type) || node.type === 'interface_declaration' || node.type === 'enum_declaration' || node.type === 'enumextension_declaration') {
      return childText(node, 'object_name', source) ?? undefined;
    }
    return childText(node, 'name', source) ?? undefined;
  },
  getSignature: (node, source) => {
    if (OBJECT_DECLARATIONS.has(node.type) || node.type === 'interface_declaration' || node.type === 'enum_declaration' || node.type === 'enumextension_declaration') {
      return objectSignature(node, source);
    }
    if (METHOD_DECLARATIONS.has(node.type)) return methodSignature(node, source);
    if (FIELD_DECLARATIONS.has(node.type)) return fieldSignature(node, source);
    return undefined;
  },
  extractVariables: extractAlVariables,
  extractImport: (node, source) => {
    const name = getChildByField(node, 'name') ??
      node.namedChildren.find((c) => c.type === 'namespace_name' || c.type === 'identifier');
    if (!name) return null;
    return {
      moduleName: getNodeText(name, source).replace(/\s+/g, ''),
      signature: getNodeText(node, source).trim(),
    };
  },
  visitNode: (node, ctx) => {
    if (OBJECT_DECLARATIONS.has(node.type) || node.type === 'interface_declaration' || node.type === 'enum_declaration' || node.type === 'enumextension_declaration') {
      return handleObject(node, ctx);
    }
    if (METHOD_DECLARATIONS.has(node.type)) return handleMethod(node, ctx);
    if (FIELD_DECLARATIONS.has(node.type)) return handleField(node, ctx);
    if (node.type === 'action_declaration') return handleMethod(node, ctx);
    if (node.type === 'enum_value_declaration') {
      const name = childText(node, 'name', ctx.source);
      if (name) ctx.createNode('enum_member', name, node);
      return true;
    }
    if (node.type === 'variable_declaration') return handleVariable(node, ctx);
    return false;
  },
};
