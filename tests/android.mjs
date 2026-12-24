// Opt-in integration: use a reviewed wrapper, JDK 17 and licensed API/build tools 35.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {baseline,saveTrust} from '../scripts/workbench/policy.mjs';
import {workspace} from '../scripts/workbench/index.mjs';

const [base,zip,pin,jdk,sdk]=process.argv.slice(2);
if (!sdk) throw Error('Usage: node tests/android.mjs WRAPPER_ROOT GRADLE_ZIP WRAPPER_SHA256 JDK17 SDK35');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'aw-android-'));
process.env.XDG_STATE_HOME=path.join(tmp,'state');
const root=path.join(tmp,'project');
const put=(file,content)=>{
  const dest=path.join(root,file);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,content);
};
try {
  for (const file of ['gradlew','gradle/wrapper/gradle-wrapper.jar','gradle/wrapper/gradle-wrapper.properties'])
    put(file,fs.readFileSync(path.join(base,file)));
  put('settings.gradle',`pluginManagement {repositories {google();mavenCentral()}}
dependencyResolutionManagement {repositories {google();mavenCentral()}}
rootProject.name='Trial'
include ':app'`);
  put('app/build.gradle',`plugins {id 'com.android.application' version '8.9.2'}
android {
  namespace 'sample.aw'
  compileSdk 35
  buildToolsVersion '35.0.0'
  defaultConfig {minSdk 26; targetSdk 35; versionCode 1; versionName '1'}
}
dependencies {implementation 'com.google.code.gson:gson:2.11.0'}
tasks.matching { it.name=='assembleDebug' }.configureEach {
  doLast {
    assert file('build/outputs/apk/debug/app-debug.apk').length()>1024
    println 'AGP_APK_OK offline='+gradle.startParameter.offline
  }
}`);
  put('app/src/main/AndroidManifest.xml','<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:label="@string/title"/></manifest>');
  put('app/src/main/res/values/strings.xml','<resources><string name="title">Trial</string></resources>');
  put('app/src/main/java/sample/aw/Main.java','package sample.aw; public class Main extends android.app.Activity { String value=new com.google.gson.Gson().toJson(42); }');
  saveTrust(root,'omp',baseline(root,'omp'),'development',{});
  const session=role=>workspace({root,host:'omp',role,session:'trial',reject:()=>{}});
  const {preparation}=await session('main').execute({op:'scope'});
  execFileSync(process.execPath,[preparation.program,'omp','gradle','--online','--resolve','--distribution',zip,'--wrapper-sha256',pin,
    '--jdk',jdk,'--sdk',sdk,'--platform','35','--build-tools','35.0.0'],{cwd:root,stdio:'inherit',timeout:620000});
  const result=await session('reviewer').execute({op:'run',id:'gradle-assembleDebug'});
  assert(result.passed,result.output);assert.match(result.output,/AGP_APK_OK offline=true/);
  assert(!fs.existsSync(path.join(root,'app/build')));
  console.log('Android Gradle Plugin: resolved public dependencies, built a debug APK again offline, with no checkout outputs.');
} finally {fs.rmSync(tmp,{recursive:true,force:true});}
