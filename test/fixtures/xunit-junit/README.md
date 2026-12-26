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

## Asserts with their own message

`own-message.xml` is what the same versions wrote in the same image for asserts that carry their own message, run in a Podman container with only the project folder mounted at `/work`:

```bash
podman run --rm -v <project folder>:/work -w /work mcr.microsoft.com/dotnet/sdk:9.0 dotnet test --logger "junit;LogFilePath=report.xml"
```

The build warns xUnit2020 on the `Assert.True(false, …)` and `Assert.False(true, …)` lines and goes on; all 4 tests failed. The machine's name in `hostname` was replaced by `host`, and line endings and a byte order mark were not kept.

To record it again, make the project as above with the same `Calc.csproj`, give it this `Tests.cs` as its only source file, run the command and keep its `report.xml` as `own-message.xml`.

```csharp
using System;
using Xunit;

public class CalcTests
{
    [Fact]
    public void TrueWithMessage() => Assert.True(false, "why");

    [Fact]
    public void FalseWithMessage() => Assert.False(true, "why");

    [Fact]
    public void FailWithMessage() => Assert.Fail("why");

    [Fact]
    public void ThrownException() => throw new InvalidOperationException("boom");
}
```
