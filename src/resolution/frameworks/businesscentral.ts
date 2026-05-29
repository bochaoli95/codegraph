/**
 * Business Central AL resolver.
 *
 * Handles AL object-extension relationships and the common local-variable
 * receiver pattern: `Helper: Codeunit "Sales Helper"; Helper.PostDocument()`.
 */
import { Node } from '../../types';
import { FrameworkResolver, ResolutionContext, ResolvedRef, UnresolvedRef } from '../types';

const EXTENSION_BASE: Record<string, string> = {
  tableextension: 'table',
  pageextension: 'page',
  reportextension: 'report',
  enumextension: 'enum',
  permissionsetextension: 'permissionset',
  profileextension: 'profile',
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

function signatureKeyword(node: Node): string {
  return node.signature?.split(/\s+/)[0]?.toLowerCase() ?? '';
}

function resolveObjectByName(ref: UnresolvedRef, context: ResolutionContext): ResolvedRef | null {
  if (ref.referenceKind !== 'extends' && ref.referenceKind !== 'implements') return null;
  const source = context.getNodesInFile(ref.filePath).find((n) => n.id === ref.fromNodeId);
  const sourceKeyword = source ? signatureKeyword(source) : '';
  const expectedKeyword =
    ref.referenceKind === 'implements'
      ? 'interface'
      : EXTENSION_BASE[sourceKeyword] ?? '';

  const candidates = context.getNodesByName(ref.referenceName).filter(
    (n) => n.language === 'al' && (n.kind === 'class' || n.kind === 'interface' || n.kind === 'enum')
  );
  if (candidates.length === 0) return null;

  const exactType = expectedKeyword
    ? candidates.find((n) => signatureKeyword(n) === expectedKeyword)
    : undefined;
  const best = exactType ?? candidates[0]!;
  return {
    original: ref,
    targetNodeId: best.id,
    confidence: exactType ? 0.95 : 0.75,
    resolvedBy: 'framework',
  };
}

function parseVariableObjectName(signature: string | undefined, variableName: string): string | null {
  if (!signature) return null;
  const suffix = new RegExp(`\\s+${variableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  const withoutName = signature.replace(suffix, '').trim();
  const match = withoutName.match(/^(?:Record|Codeunit|Page|Report|Query|Xmlport|XmlPort|Interface|Enum|Table)\s+(.+)$/i);
  if (!match) return null;
  return cleanName(match[1]!);
}

function findReceiverType(ref: UnresolvedRef, receiver: string, context: ResolutionContext): string | null {
  const inFile = context.getNodesInFile(ref.filePath);
  const variables = inFile.filter(
    (n) =>
      n.language === 'al' &&
      n.kind === 'variable' &&
      n.name === receiver &&
      n.startLine <= ref.line
  );
  variables.sort((a, b) => b.startLine - a.startLine);
  for (const variable of variables) {
    const objectName = parseVariableObjectName(variable.signature, receiver);
    if (objectName) return objectName;
  }
  return null;
}

function resolveReceiverMethod(ref: UnresolvedRef, context: ResolutionContext): ResolvedRef | null {
  const match = ref.referenceName.match(/^(\w+)\.(\w+)$/);
  if (!match) return null;
  const [, receiver, methodName] = match;
  const objectName = findReceiverType(ref, receiver!, context);
  if (!objectName) return null;

  const methods = context.getNodesByName(methodName!).filter(
    (n) =>
      n.language === 'al' &&
      n.kind === 'method' &&
      (n.qualifiedName === `${objectName}::${methodName}` ||
        n.qualifiedName.endsWith(`::${objectName}::${methodName}`))
  );
  if (methods.length === 0) return null;

  return {
    original: ref,
    targetNodeId: methods[0]!.id,
    confidence: methods.length === 1 ? 0.9 : 0.75,
    resolvedBy: 'framework',
  };
}

function resolveEventSubscriber(ref: UnresolvedRef, context: ResolutionContext): ResolvedRef | null {
  const match = ref.referenceName.match(/^EventSubscriber:(.+)::([^:]+)$/);
  if (!match) return null;
  const [, publisherName, eventName] = match;
  const publishers = context.getNodesByName(eventName!).filter(
    (n) =>
      n.language === 'al' &&
      n.kind === 'method' &&
      n.decorators?.some((d) => d === 'IntegrationEvent' || d === 'BusinessEvent') &&
      (n.qualifiedName === `${publisherName}::${eventName}` ||
        n.qualifiedName.endsWith(`::${publisherName}::${eventName}`))
  );
  if (publishers.length !== 1) return null;
  return {
    original: ref,
    targetNodeId: publishers[0]!.id,
    confidence: 0.95,
    resolvedBy: 'framework',
  };
}

export const businessCentralResolver: FrameworkResolver = {
  name: 'businesscentral',
  languages: ['al'],

  detect(context: ResolutionContext): boolean {
    return context.getAllFiles().some((file) => file.toLowerCase().endsWith('.al'));
  },

  claimsReference(name: string): boolean {
    return name.startsWith('EventSubscriber:');
  },

  resolve(ref: UnresolvedRef, context: ResolutionContext): ResolvedRef | null {
    if (ref.language !== 'al') return null;
    return (
      resolveEventSubscriber(ref, context) ??
      resolveReceiverMethod(ref, context) ??
      resolveObjectByName(ref, context)
    );
  },
};
