/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Dictionary, values } from '@azure-tools/linq';
import {
  SchemaDetails,
  LanguageDetails,
  EnhancedTypeDeclaration,
  Boolean,
  SchemaDefinitionResolver,
} from '../llcsharp/exports';
import { State } from './state';
import { Project as codeDomProject } from '@azure-tools/codegen-csharp';
import { ModelExtensionsNamespace } from '../models/model-extensions';
import { pwshHeaderText } from '../utils/powershell-comment';

import { ModuleNamespace } from '../module/module-namespace';
import { CmdletNamespace } from '../cmdlets/namespace';
import { AutorestExtensionHost as Host } from '@autorest/extension-base';
import {
  codemodel,
  PropertyDetails,
  exportedModels as T,
} from '@azure-tools/codemodel-v3';
import { DeepPartial, comment } from '@azure-tools/codegen';
import { PwshModel } from '../utils/PwshModel';
import { ModelState } from '../utils/model-state';
import {
  BooleanSchema,
  ChoiceSchema,
  ConstantSchema,
  Schema as NewSchema,
  SchemaType,
} from '@autorest/codemodel';
import { TspHost } from '../utils/tsp-host';
import { escapePsSingleQuoted, escapeCSharpString } from '../utils/escape';

/** Escapes a value for a PowerShell single-quoted literal inside a .psd1 emitted from a C# string literal (ExportPsd1.cs). */
function escapePsd1InCSharp(value: unknown): string {
  return escapeCSharpString(escapePsSingleQuoted(value));
}

/** Escapes the characters that are expanded inside a PowerShell double-quoted string ('"' is expected to be already doubled). */
function escapePsDoubleQuotedExpansion(value: string): string {
  // PowerShell also treats the curly double quotes as '"'; doubling escapes them like '""'.
  return value.replace(/`/g, '``').replace(/\$/g, '`$').replace(/[\u201C\u201D\u201E]/g, (q) => q + q);
}

// Config values below are embedded verbatim into generated PowerShell, C#, XML and file names,
// so they are validated up front instead of being escaped for every one of those contexts.
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
// Includes the curly single/double quotes, which PowerShell treats as ' and ".
const UNSAFE_PATH_CHARS = /['"`$;<>&|\r\n\0\u2018\u2019\u201A\u201B\u201C\u201D\u201E]/;
const SAFE_URL_PREFIX = /^https?:\/\/[^\s'"`$<>#\u2018\u2019\u201A\u201B\u201C\u201D\u201E]*$/;
const SAFE_IDENTIFIER = /^[A-Za-z0-9_]*$/;
const SAFE_CSHARP_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_NAMESPACE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
// Same Semantic Versioning pattern that ExportPsd1.cs enforces at build time.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const ROOTED_PATH = /^([\\/]|[A-Za-z]:)/;

export type Schema = T.SchemaT<
  LanguageDetails<SchemaDetails>,
  LanguageDetails<PropertyDetails>
>;

export interface Metadata {
  authors: string;
  owners: string;
  requireLicenseAcceptance: boolean;
  description: string;
  copyright: string;
  tags: string;
  companyName: string;
  licenseUri: string;
  projectUri: string;
  // Pre-escaped forms of the values above for the templates that embed them as code.
  descriptionAsPsLiteral: string;
  authorsAsPsd1String: string;
  companyNameAsPsd1String: string;
  copyrightAsPsd1String: string;
  descriptionAsPsd1String: string;
  tagsAsPsd1String: string;
  licenseUriAsPsd1String: string;
  projectUriAsPsd1String: string;
  requiredModules: Array<PsRequiredModule>;
  requiredModulesAsString: string;
  requiredAssemblies: Array<string>;
  requiredAssembliesAsString: string;
  nestedModules: Array<string>;
  nestedModulesAsString: string;
  formatsToProcess: Array<string>;
  formatsToProcessAsString: string;
  typesToProcess: Array<string>;
  typesToProcessAsString: string;
  scriptsToProcess: Array<string>;
  scriptsToProcessAsString: string;
  functionsToExport: Array<string>;
  functionsToExportAsString: string;
  cmdletsToExport: Array<string>;
  cmdletsToExportAsString: string;
  aliasesToExport: Array<string>;
  aliasesToExportAsString: string;
}

export interface PsRequiredModule {
  name: string;
  version: string;
}

interface ModelCmdletDirective {
  'model-name': string;
  'cmdlet-name'?: string
}
export class NewPSSwitch extends Boolean {
  get declaration(): string {
    return `global::System.Management.Automation.SwitchParameter${this.isRequired ? '' : '?'}`;
  }
}
export class PSSchemaResolver extends SchemaDefinitionResolver {
  inResolve = false;
  resolveTypeDeclaration(
    schema: NewSchema | undefined,
    required: boolean,
    state: ModelState<PwshModel>,
    isFixedArray?: boolean
  ): EnhancedTypeDeclaration {
    const before = this.inResolve;
    try {
      if (!this.inResolve) {
        this.inResolve = true;
        if (
          schema &&
          (schema.type === SchemaType.Boolean ||
            (schema.type === SchemaType.Constant &&
              (<ConstantSchema>schema).valueType.type === SchemaType.Boolean) ||
            (schema.type === SchemaType.Choice &&
              (<any>schema).choiceType.type === SchemaType.Boolean))
        ) {
          return new NewPSSwitch(<BooleanSchema>schema, required);
        }
      }

      return super.resolveTypeDeclaration(schema, required, state, isFixedArray);
    } finally {
      this.inResolve = before;
    }
  }
}

export class Project extends codeDomProject {
  public azure!: boolean;
  public addToString!: boolean;
  public license!: string;
  public pwshCommentHeader!: string;
  public pwshCommentHeaderForCsharp!: string;
  // For the header embedded in a PowerShell double-quoted string (create-model-cmdlets.ps1).
  public pwshCommentHeaderForPsDoubleQuoted!: string;
  public csharpCommentHeader!: string;
  public csharpCommentHeaderForCsharp!: string;
  public cmdletFolder!: string;
  public modelCmdletFolder!: string;
  public endpointResourceIdKeyName!: string;
  public endpointSuffixKeyName!: string;
  public enableChangeSafety!: boolean;

  public customFolder!: string;
  public utilsFolder!: string;
  public internalFolder!: string;
  public testFolder!: string;
  public runtimeFolder!: string;
  public binFolder!: string;
  public objFolder!: string;
  public exportsFolder!: string;
  public docsFolder!: string;
  public examplesFolder!: string;
  public resourcesFolder!: string;
  public uxFolder!: string;
  public serviceName!: string;
  public moduleName!: string;
  public title!: string;
  public rootModuleName!: string;
  public csproj!: string;
  public nuspec!: string;
  public gitIgnore!: string;
  public gitAttributes!: string;
  public propertiesExcludedForTableview!: string;
  public excludedTableviewProperties!: Array<string>;
  public readme!: string;
  // Escaped for embedding in PowerShell single-quoted literals in build-module.ps1.
  public afterBuildTasksPath!: string;
  public afterBuildTasksArgs!: string;
  public assemblyInfoPath!: string;
  public assemblyCompany!: string;
  public assemblyProduct!: string;
  public assemblyCopyright!: string;
  public dllName!: string;
  public dll!: string;
  public psd1!: string;
  public psm1!: string;
  public psm1Custom!: string;
  public psm1Internal!: string;
  public formatPs1xml!: string;
  public autoSwitchView!: boolean;
  public apiFolder!: string;
  public baseFolder!: string;
  public moduleFolder!: string;
  public schemaDefinitionResolver!: SchemaDefinitionResolver;
  public moduleVersion!: string;
  public profiles!: Array<string>;
  public modelCmdlets!: Array<ModelCmdletDirective>;
  public modelCmdletsInPS!: string;
  public inputHandlers!: Array<string>;

  public prefix!: string;
  public subjectPrefix!: string;
  public projectNamespace!: string;
  public overrides!: Dictionary<string>;
  public serviceNamespace!: ModuleNamespace;
  public cmdlets!: CmdletNamespace;

  public modelsExtensions!: ModelExtensionsNamespace;
  public accountsVersionMinimum!: string;
  public dependencyModuleFolder!: string;
  public metadata!: Metadata;
  public state!: State;
  public helpLinkPrefix!: string;
  public fixedArray!: boolean;
  get model() {
    return <PwshModel>this.state.model;
  }

  constructor(
    protected service: Host | TspHost,
    objectInitializer?: DeepPartial<Project>
  ) {
    super();
    this.apply(objectInitializer);
  }

  public async init(state?: ModelState<PwshModel>): Promise<this> {
    await super.init();

    this.state = await new State(this.service).init(this);

    if (state) {
      this.state.model = state.model;
    }

    this.schemaDefinitionResolver = new PSSchemaResolver(this.state.project.fixedArray);

    this.projectNamespace = this.state.model.language.csharp?.namespace || '';

    this.overrides = {
      'Carbon.Json.Converters': `${this.projectNamespace}.Runtime.Json`,
      'Carbon.Internal.Extensions': `${this.projectNamespace}.Runtime.Json`,
      'Carbon.Internal': `${this.projectNamespace}.Runtime.Json`,
      'Carbon.Data': `${this.projectNamespace}.Runtime.Json`,
      'using Data;': '',
      'using Parser;': '',
      'using Converters;': '',
      'using Internal.Extensions;': '',

      'Carbon.Json.Parser': `${this.projectNamespace}.Runtime.Json`,
      'Carbon.Json': `${this.projectNamespace}.Runtime.Json`,
      'Microsoft.Rest.ClientRuntime': `${this.projectNamespace}.Runtime`,
      'Microsoft.Message.ClientRuntime': `${this.projectNamespace}.Runtime`,
      'Microsoft.generated.runtime.Properties': `${this.projectNamespace}.generated.runtime.Properties`,
      'Microsoft.Rest': `${this.projectNamespace}`,
    };

    // Values
    this.moduleVersion = await this.state.getValue('module-version');
    // skip-for-time-being
    //this.profiles = this.model.info.extensions['x-ms-metadata'].profiles || [];
    this.profiles = [];
    this.accountsVersionMinimum = '2.7.5';
    this.helpLinkPrefix = await this.state.getValue('help-link-prefix');
    this.metadata = await this.state.resolveConfigReferencesDeep(await this.state.getValue<Metadata>('metadata'));
    this.preprocessMetadata();
    this.license = await this.state.getValue('header-text', '');
    const pwshLicenseHeader = await this.state.getValue(
      'pwsh-license-header',
      ''
    );
    // if pwsh license header is not set, use the license set by license-header
    this.pwshCommentHeader = comment(
      pwshLicenseHeader
        ? pwshHeaderText(
          pwshLicenseHeader,
          await this.service.getValue('header-definitions')
        )
        : this.license,
      '#'
    );
    this.pwshCommentHeaderForCsharp = this.pwshCommentHeader.replace(
      /"/g,
      '""'
    );
    this.pwshCommentHeaderForPsDoubleQuoted = escapePsDoubleQuotedExpansion(this.pwshCommentHeaderForCsharp);
    this.csharpCommentHeader = comment(
      pwshLicenseHeader
        ? pwshHeaderText(
          pwshLicenseHeader,
          await this.service.getValue('header-definitions')
        )
        : this.license,
      '//'
    );
    this.csharpCommentHeaderForCsharp = this.csharpCommentHeader.replace(/"/g, '""');

    // modelcmdlets are models that we will create cmdlets for.
    this.modelCmdlets = [];
    let directives: Array<any> = [];
    const allDirectives = await this.state.service.getValue('directive');
    directives = values(<any>allDirectives).toArray();
    for (const directive of directives.filter((each) => each['model-cmdlet'])) {
      this.modelCmdlets = this.modelCmdlets.concat(
        <ConcatArray<ModelCmdletDirective>>values(directive['model-cmdlet']).toArray()
      );
    }
    this.modelCmdletsInPS = this.modelCmdlets.map(each => `@{modelName='${escapePsSingleQuoted(each['model-name'])}'; cmdletName='${escapePsSingleQuoted(each['cmdlet-name'] || '')}'}`).join(', ') || '';
    // input handlers
    this.inputHandlers = await this.state.getValue('input-handlers', []);
    // Flags
    this.azure = this.model.language.default.isAzure;
    this.addToString = await this.state.getValue('nested-object-to-string', this.azure ? true : false);
    // Names
    this.prefix = this.model.language.default.prefix;
    this.serviceName = this.model.language.default.serviceName;
    this.subjectPrefix = this.model.language.default.subjectPrefix;
    this.moduleName = await this.state.getValue('module-name');
    this.title = await this.state.getValue('title');
    this.rootModuleName = await this.state.getValue('root-module-name', '');
    this.dllName = await this.state.getValue('dll-name');
    // Azure PowerShell data plane configuration
    if (this.azure) {
      this.endpointResourceIdKeyName = await this.state.getValue(
        'endpoint-resource-id-key-name',
        ''
      );
      this.endpointSuffixKeyName = await this.state.getValue(
        'endpoint-suffix-key-name',
        ''
      );
    }

    // Folders
    this.baseFolder = await this.state.getValue('current-folder');
    this.moduleFolder = await this.state.getValue('module-folder');
    this.cmdletFolder = await this.state.getValue('cmdlet-folder');
    this.modelCmdletFolder = await this.state.getValue('model-cmdlet-folder');

    this.customFolder = await this.state.getValue('custom-cmdlet-folder');
    this.utilsFolder = await this.state.getValue('utils-cmdlet-folder');
    this.internalFolder = await this.state.getValue('internal-cmdlet-folder');
    this.testFolder = await this.state.getValue('test-folder');
    this.runtimeFolder = await this.state.getValue('runtime-folder');
    this.apiFolder = await this.state.getValue('api-folder');

    this.binFolder = await this.state.getValue('bin-folder');
    this.objFolder = await this.state.getValue('obj-folder');
    this.exportsFolder = await this.state.getValue('exports-folder');
    this.docsFolder = await this.state.getValue('docs-folder');
    this.dependencyModuleFolder = await this.state.getValue(
      'dependency-module-folder'
    );
    this.examplesFolder = await this.state.getValue('examples-folder');
    this.resourcesFolder = await this.state.getValue('resources-folder');
    this.uxFolder = await this.state.getValue('ux-folder');

    // configuration for whether to use fixed array in generated code of model, default is false
    this.fixedArray = await this.state.getValue('fixed-array', false);

    // Change Safety: opt-in per module. When true, azure management-plane write-verb cmdlets get the
    // -AcquirePolicyToken / -ChangeReference parameters. Default false so the rollout is controlled
    // (a module opts in, alongside bumping its Az.Accounts minimum), not organic on every regeneration.
    this.enableChangeSafety = await this.state.getValue('enable-change-safety', false);

    // File paths
    this.csproj = await this.state.getValue('csproj');
    this.dll = await this.state.getValue('dll');
    this.psd1 = await this.state.getValue('psd1');
    this.psm1 = await this.state.getValue('psm1');
    this.psm1Custom = await this.state.getValue('psm1-custom');
    this.psm1Internal = await this.state.getValue('psm1-internal');
    this.formatPs1xml = await this.state.getValue('format-ps1xml');
    this.autoSwitchView = await this.state.getValue('auto-switch-view', true);
    this.nuspec = await this.state.getValue('nuspec');
    this.gitIgnore = `${this.baseFolder}/.gitignore`;
    this.gitAttributes = `${this.baseFolder}/.gitattributes`;
    this.readme = `${this.baseFolder}/README.md`;
    const afterBuildTasksPath: string = await this.state.getValue('after-build-tasks-path', '');
    this.validateAfterBuildTasksPath(afterBuildTasksPath);
    this.afterBuildTasksPath = escapePsSingleQuoted(afterBuildTasksPath);

    const afterBuildTasksArgsDictionary: Dictionary<string> = await this.state.resolveConfigReferencesDeep(await this.state.getValue<Dictionary<string>>('after-build-tasks-args', {}));
    this.afterBuildTasksArgs = escapePsSingleQuoted(JSON.stringify(afterBuildTasksArgsDictionary));

    this.assemblyInfoPath = await this.state.getValue('assemblyInfo-path', '');
    this.assemblyCompany = await this.state.getValue('assembly-company', '');
    this.assemblyProduct = await this.state.getValue('assembly-product', '');
    this.assemblyCopyright = await this.state.getValue('assembly-copyright', '');

    // excluded properties in table view
    const excludedList = <Array<string>>(
      values(
        <any>await this.state.getValue('exclude-tableview-properties', [])
      ).toArray()
    );
    this.excludedTableviewProperties = excludedList ?? [];
    this.propertiesExcludedForTableview = excludedList
      ? excludedList.join(',')
      : '';

    this.validateSettings();
    this.state.checkpoint();

    // add project namespace
    this.serviceNamespace = new ModuleNamespace(this.state);
    this.serviceNamespace.header = this.license;
    this.addNamespace(this.serviceNamespace);

    this.modelsExtensions = new ModelExtensionsNamespace(
      this.serviceNamespace,
      <any>this.state.model.schemas,
      this.state.path('components', 'schemas')
    );
    this.modelsExtensions.header = this.license;
    this.addNamespace(this.modelsExtensions);

    // add cmdlet namespace
    this.cmdlets = await new CmdletNamespace(
      this.serviceNamespace,
      this.state
    ).init();
    this.cmdlets.header = this.license;
    this.addNamespace(this.cmdlets);

    // abort now if we have any errors.
    this.state.checkpoint();
    return this;
  }

  /**
   * Preprocess some list properties in metadata to string properties,
   * so they can be easily used in csharp templates.
   */
  private preprocessMetadata() {
    if (this.metadata) {
      this.metadata = {
        ...this.metadata,
        descriptionAsPsLiteral: escapePsSingleQuoted(this.metadata.description),
        authorsAsPsd1String: escapePsd1InCSharp(this.metadata.authors),
        companyNameAsPsd1String: escapePsd1InCSharp(this.metadata.companyName),
        copyrightAsPsd1String: escapePsd1InCSharp(this.metadata.copyright),
        descriptionAsPsd1String: escapePsd1InCSharp(this.metadata.description),
        // tags are split on ' ' and each wrapped in '...' by ToPsList() at build time; quotes never contain spaces, so pre-escaping the whole string is safe.
        tagsAsPsd1String: escapePsd1InCSharp(this.metadata.tags),
        licenseUriAsPsd1String: escapePsd1InCSharp(this.metadata.licenseUri),
        projectUriAsPsd1String: escapePsd1InCSharp(this.metadata.projectUri),
        // The *AsString values below are only embedded in C# string literals in ExportPsd1.cs.
        requiredModulesAsString: this.metadata.requiredModules
          ? this.metadata.requiredModules
            .map(
              (m) =>
                `@{ModuleName = '${escapePsd1InCSharp(m.name)}'; ModuleVersion = '${escapePsd1InCSharp(m.version)}'}`
            )
            ?.join(', ')
          : 'undefined',
        requiredAssembliesAsString: this.convertToPsListAsString(
          this.metadata.requiredAssemblies
        ),
        nestedModulesAsString: this.convertToPsListAsString(
          this.metadata.nestedModules
        ),
        formatsToProcessAsString: this.convertToPsListAsString(
          this.metadata.formatsToProcess
        ),
        typesToProcessAsString: this.convertToPsListAsString(
          this.metadata.typesToProcess
        ),
        scriptsToProcessAsString: this.convertToPsListAsString(
          this.metadata.scriptsToProcess
        ),
        functionsToExportAsString: this.convertToPsListAsString(
          this.metadata.functionsToExport
        ),
        cmdletsToExportAsString: this.convertToPsListAsString(
          this.metadata.cmdletsToExport
        ),
        aliasesToExportAsString: this.convertToPsListAsString(
          this.metadata.aliasesToExport
        ),
      };
    }
  }

  private reportInvalidSetting(setting: string, value: unknown, expected: string) {
    this.state.error(`Invalid value for '${setting}': ${JSON.stringify(value)}. ${expected}`, []);
  }

  private validateSettings() {
    const names: Array<[string, string]> = [
      ['module-name', this.moduleName],
      ['root-module-name', this.rootModuleName],
      ['dll-name', this.dllName],
    ];
    for (const [setting, value] of names) {
      if (value && !SAFE_NAME.test(`${value}`)) {
        this.reportInvalidSetting(setting, value, 'Only letters, digits, \'.\', \'_\' and \'-\' are allowed.');
      }
    }

    const paths: Array<[string, string]> = [
      ['current-folder', this.baseFolder],
      ['module-folder', this.moduleFolder],
      ['cmdlet-folder', this.cmdletFolder],
      ['model-cmdlet-folder', this.modelCmdletFolder],
      ['custom-cmdlet-folder', this.customFolder],
      ['utils-cmdlet-folder', this.utilsFolder],
      ['internal-cmdlet-folder', this.internalFolder],
      ['test-folder', this.testFolder],
      ['runtime-folder', this.runtimeFolder],
      ['api-folder', this.apiFolder],
      ['bin-folder', this.binFolder],
      ['obj-folder', this.objFolder],
      ['exports-folder', this.exportsFolder],
      ['docs-folder', this.docsFolder],
      ['dependency-module-folder', this.dependencyModuleFolder],
      ['examples-folder', this.examplesFolder],
      ['resources-folder', this.resourcesFolder],
      ['ux-folder', this.uxFolder],
      ['csproj', this.csproj],
      ['dll', this.dll],
      ['psd1', this.psd1],
      ['psm1', this.psm1],
      ['psm1-custom', this.psm1Custom],
      ['psm1-internal', this.psm1Internal],
      ['format-ps1xml', this.formatPs1xml],
      ['nuspec', this.nuspec],
    ];
    for (const [setting, value] of paths) {
      if (value && UNSAFE_PATH_CHARS.test(`${value}`)) {
        this.reportInvalidSetting(setting, value, 'Paths must not contain quotes, backticks, \'$\', \';\', \'<\', \'>\', \'&\', \'|\' or line breaks.');
      }
    }

    if (this.helpLinkPrefix && !SAFE_URL_PREFIX.test(`${this.helpLinkPrefix}`)) {
      this.reportInvalidSetting('help-link-prefix', this.helpLinkPrefix, 'Expected an http(s) URL without whitespace, quotes, backticks, \'$\', \'<\', \'>\' or \'#\'.');
    }

    const identifiers: Array<[string, string]> = [
      ['prefix', this.prefix],
      ['subject-prefix', this.subjectPrefix],
    ];
    for (const [setting, value] of identifiers) {
      if (value && !SAFE_IDENTIFIER.test(`${value}`)) {
        this.reportInvalidSetting(setting, value, 'Only letters, digits and \'_\' are allowed.');
      }
    }

    if (this.projectNamespace && !SAFE_NAMESPACE.test(`${this.projectNamespace}`)) {
      this.reportInvalidSetting('namespace', this.projectNamespace, 'Expected a dotted C# namespace of letters, digits and \'_\'.');
    }

    if (this.moduleVersion !== undefined && this.moduleVersion !== null && !SEMVER.test(`${this.moduleVersion}`)) {
      this.reportInvalidSetting('module-version', this.moduleVersion, 'Expected a Semantic Version such as 1.2.3 or 1.2.3-preview.');
    }

    // emitted as the PowerShell literal $true/$false (e.g. run-module.ps1)
    if (this.azure !== undefined && typeof this.azure !== 'boolean' && !/^(true|false)$/i.test(`${this.azure}`)) {
      this.reportInvalidSetting('azure', this.azure, 'Expected true or false.');
    }

    // emitted as XML element text in the .nuspec
    const requireLicenseAcceptance = this.metadata?.requireLicenseAcceptance;
    if (requireLicenseAcceptance !== undefined && requireLicenseAcceptance !== null && typeof requireLicenseAcceptance !== 'boolean' && !/^(true|false)$/i.test(`${requireLicenseAcceptance}`)) {
      this.reportInvalidSetting('metadata.requireLicenseAcceptance', requireLicenseAcceptance, 'Expected true or false.');
    }

    // embedded in a C# verbatim string (ExportFormatPs1xml.cs)
    for (const property of this.excludedTableviewProperties) {
      if (!SAFE_CSHARP_IDENTIFIER.test(`${property}`)) {
        this.reportInvalidSetting('exclude-tableview-properties', property, 'Expected property names made of letters, digits and \'_\'.');
      }
    }

    // used as C# class names and as file names under the custom folder
    for (const handler of values(this.inputHandlers ?? [])) {
      if (!SAFE_CSHARP_IDENTIFIER.test(`${handler}`)) {
        this.reportInvalidSetting('input-handlers', handler, 'Expected a C# class name made of letters, digits and \'_\'.');
      }
    }
  }

  /**
   * The after-build script is dot-sourced by build-module.ps1 by design; only accept a plain
   * relative .ps1 path (joined with the module folder), not a rooted path or one carrying script syntax.
   * '..' is intentionally allowed: Azure PowerShell modules point at a shared script outside the module
   * folder (e.g. ../../../tools/BuildScripts/AdaptAutorestModule.ps1), and the config is author-controlled.
   */
  private validateAfterBuildTasksPath(value: string) {
    if (!value) {
      return;
    }
    if (UNSAFE_PATH_CHARS.test(`${value}`) || ROOTED_PATH.test(`${value}`) || !/\.ps1$/i.test(`${value}`)) {
      this.reportInvalidSetting('after-build-tasks-path', value, 'Expected a relative path to a .ps1 script without quotes, backticks, \'$\', \';\', \'<\', \'>\', \'&\', \'|\' or line breaks.');
    }
  }

  private convertToPsListAsString(items: Array<string>): string {
    return items ? items.map((i) => `'${escapePsd1InCSharp(i)}'`).join(', ') : 'undefined';
  }
}