import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CodeGraph } from '../src';
import { extractFromSource } from '../src/extraction';
import { detectLanguage, getSupportedLanguages, initGrammars, isLanguageSupported, loadGrammarsForLanguages } from '../src/extraction/grammars';

beforeAll(async () => {
  await initGrammars();
  await loadGrammarsForLanguages(['al']);
});

describe('AL language support', () => {
  it('detects and reports AL support', () => {
    expect(detectLanguage('SalesHelper.al')).toBe('al');
    expect(isLanguageSupported('al')).toBe(true);
    expect(getSupportedLanguages()).toContain('al');
  });

  it('extracts Business Central objects, members, fields, and calls', () => {
    const code = `
namespace MyCompany.Sales;

table 50100 Customer
{
    fields
    {
        field(1; Name; Text[100])
        {
        }
    }
}

interface "Posting Interface"
{
    procedure PostDocument(CustomerNo: Code[20]);
}

codeunit 50101 "Sales Helper" implements "Posting Interface"
{
    [IntegrationEvent(false, false)]
    local procedure OnBeforePost(CustomerNo: Code[20])
    begin
    end;

    procedure PostDocument(CustomerNo: Code[20])
    var
        Customer: Record Customer;
    begin
        OnBeforePost(CustomerNo);
        Customer.Get(CustomerNo);
    end;
}
`;
    const result = extractFromSource('SalesHelper.al', code);

    const ns = result.nodes.find((n) => n.kind === 'namespace');
    expect(ns?.name).toBe('MyCompany.Sales');

    const table = result.nodes.find((n) => n.kind === 'class' && n.name === 'Customer');
    expect(table?.signature).toBe('table 50100 Customer');

    const field = result.nodes.find((n) => n.kind === 'field' && n.name === 'Name');
    expect(field?.signature).toContain('Text[100]');

    const iface = result.nodes.find((n) => n.kind === 'interface' && n.name === 'Posting Interface');
    expect(iface).toBeDefined();

    const codeunit = result.nodes.find((n) => n.kind === 'class' && n.name === 'Sales Helper');
    expect(codeunit?.signature).toBe('codeunit 50101 "Sales Helper"');

    const post = result.nodes.find((n) => n.kind === 'method' && n.qualifiedName.endsWith('Sales Helper::PostDocument'));
    expect(post?.qualifiedName).toBe('MyCompany.Sales::Sales Helper::PostDocument');

    const event = result.nodes.find((n) => n.kind === 'method' && n.name === 'OnBeforePost');
    expect(event?.decorators).toContain('IntegrationEvent');

    expect(result.unresolvedReferences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fromNodeId: codeunit?.id,
          referenceKind: 'implements',
          referenceName: 'Posting Interface',
        }),
        expect.objectContaining({
          fromNodeId: post?.id,
          referenceKind: 'calls',
          referenceName: 'OnBeforePost',
        }),
        expect.objectContaining({
          fromNodeId: post?.id,
          referenceKind: 'calls',
          referenceName: 'Customer.Get',
        }),
      ])
    );
  });

  it('extracts extension and event subscriber semantics', () => {
    const code = `
page 21 "Customer Card"
{
}

codeunit 50100 "Sales Helper"
{
    [BusinessEvent(false)]
    procedure OnBeforePost(CustomerNo: Code[20])
    begin
    end;
}

codeunit 50101 "Sales Subscriber"
{
    [EventSubscriber(ObjectType::Codeunit, Codeunit::"Sales Helper", 'OnBeforePost', '', false, false)]
    local procedure HandleBeforePost(CustomerNo: Code[20])
    begin
    end;
}

pageextension 50102 "Customer Card Ext" extends "Customer Card"
{
    actions
    {
        addlast(processing)
        {
            action(PostCustomer)
            {
                trigger OnAction()
                var
                    Helper: Codeunit "Sales Helper";
                begin
                    Helper.OnBeforePost(Rec."No.");
                end;
            }
        }
    }
}
`;
    const result = extractFromSource('CustomerCardExt.al', code);
    const extension = result.nodes.find((n) => n.kind === 'class' && n.name === 'Customer Card Ext');
    const subscriber = result.nodes.find((n) => n.kind === 'method' && n.name === 'HandleBeforePost');
    const action = result.nodes.find((n) => n.kind === 'method' && n.name === 'PostCustomer');
    const trigger = result.nodes.find((n) => n.kind === 'method' && n.name === 'OnAction');
    const helper = result.nodes.find((n) => n.kind === 'variable' && n.name === 'Helper');

    expect(extension?.signature).toBe('pageextension 50102 "Customer Card Ext" extends "Customer Card"');
    expect(action?.qualifiedName).toBe('Customer Card Ext::PostCustomer');
    expect(trigger?.qualifiedName).toBe('Customer Card Ext::PostCustomer::OnAction');
    expect(helper?.signature).toBe('Codeunit "Sales Helper" Helper');
    expect(subscriber?.decorators).toContain('EventSubscriber:Sales Helper::OnBeforePost');

    expect(result.unresolvedReferences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fromNodeId: extension?.id,
          referenceKind: 'extends',
          referenceName: 'Customer Card',
        }),
        expect.objectContaining({
          fromNodeId: subscriber?.id,
          referenceKind: 'references',
          referenceName: 'EventSubscriber:Sales Helper::OnBeforePost',
        }),
        expect.objectContaining({
          fromNodeId: trigger?.id,
          referenceKind: 'calls',
          referenceName: 'Helper.OnBeforePost',
        }),
      ])
    );
  });
});

describe('Business Central AL end-to-end framework resolution', () => {
  let tmpDir: string | undefined;
  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  it('links object extensions, receiver calls, and event subscribers', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-al-'));
    fs.writeFileSync(
      path.join(tmpDir, 'SalesFlow.al'),
      `
page 21 "Customer Card"
{
}

interface "Posting Interface"
{
    procedure PostDocument(CustomerNo: Code[20]);
}

codeunit 50100 "Sales Helper" implements "Posting Interface"
{
    [IntegrationEvent(false, false)]
    procedure OnBeforePost(CustomerNo: Code[20])
    begin
    end;

    procedure PostDocument(CustomerNo: Code[20])
    begin
        OnBeforePost(CustomerNo);
    end;
}

codeunit 50101 "Sales Subscriber"
{
    [EventSubscriber(ObjectType::Codeunit, Codeunit::"Sales Helper", 'OnBeforePost', '', false, false)]
    local procedure HandleBeforePost(CustomerNo: Code[20])
    begin
    end;
}

pageextension 50102 "Customer Card Ext" extends "Customer Card"
{
    actions
    {
        addlast(processing)
        {
            action(PostCustomer)
            {
                trigger OnAction()
                var
                    Helper: Codeunit "Sales Helper";
                begin
                    Helper.PostDocument(Rec."No.");
                end;
            }
        }
    }
}
`,
    );

    const cg = CodeGraph.initSync(tmpDir);
    await cg.indexAll();

    const classes = cg.getNodesByKind('class');
    const methods = cg.getNodesByKind('method');
    const customerCard = classes.find((n) => n.name === 'Customer Card');
    const extension = classes.find((n) => n.name === 'Customer Card Ext');
    const postDocument = methods.find((n) => n.qualifiedName === 'Sales Helper::PostDocument');
    const onAction = methods.find((n) => n.qualifiedName === 'Customer Card Ext::PostCustomer::OnAction');
    const event = methods.find((n) => n.qualifiedName === 'Sales Helper::OnBeforePost');
    const subscriber = methods.find((n) => n.qualifiedName === 'Sales Subscriber::HandleBeforePost');

    expect(customerCard).toBeDefined();
    expect(extension).toBeDefined();
    expect(postDocument).toBeDefined();
    expect(onAction).toBeDefined();
    expect(event).toBeDefined();
    expect(subscriber).toBeDefined();

    expect(cg.getOutgoingEdges(extension!.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: customerCard!.id, kind: 'extends' }),
      ])
    );

    expect(cg.getOutgoingEdges(onAction!.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: postDocument!.id, kind: 'calls' }),
      ])
    );

    expect(cg.getOutgoingEdges(event!.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: subscriber!.id,
          kind: 'calls',
          provenance: 'heuristic',
        }),
      ])
    );

    cg.close();
  });
});
