# xunit JUnit XML, recorded once

`report.xml` is what `JunitXml.TestLogger` 8.1.0 wrote for xunit 2.9.2 in a container of `mcr.microsoft.com/dotnet/sdk:9.0` (SDK 9.0.321, VSTest 17.14.2), run by hand once:

```bash
dotnet test --logger "junit;LogFilePath=report.xml"
```

After the run, the machine's name in `hostname` was replaced by `host`. `/work` is the container's folder, as recorded. Line endings and a byte order mark may differ from what the run wrote; the rest is as written.

The test class has no namespace, and the logger filed every test under the classname `UnknownNamespace.UnknownType`.

To record it again, make a project with `dotnet new xunit -n Calc`, give it the `Calc.csproj` and the `Tests.cs` below as its only source file, and run the command above in it.

```xml
<Project Sdk="Microsoft.NET.Sdk">

  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <IsPackable>false</IsPackable>
  </PropertyGroup>

  <ItemGroup>
    <PackageReference Include="coverlet.collector" Version="6.0.2" />
    <PackageReference Include="JunitXml.TestLogger" Version="8.1.0" />
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />
    <PackageReference Include="xunit" Version="2.9.2" />
    <PackageReference Include="xunit.runner.visualstudio" Version="2.8.2" />
  </ItemGroup>

  <ItemGroup>
    <Using Include="Xunit" />
  </ItemGroup>

</Project>
```

```csharp
using System;
using Xunit;

public class CalcTests
{
    [Fact]
    public void Adds() => Assert.Equal(4, 2 + 2);

    [Fact]
    public void FailedAssert() => Assert.Equal(5, 2 + 2);

    [Fact]
    public void ThrownException() => throw new InvalidOperationException("boom");
}
```
