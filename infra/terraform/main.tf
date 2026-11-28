# One small EC2 instance running the backend compose stack (the web app is on Vercel).
#   cd infra/terraform && terraform init && terraform apply -var ssh_cidr=$(curl -s ifconfig.me)/32
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

provider "aws" {
  region = var.region
}

variable "region" {
  type    = string
  default = "me-central-1"
}

variable "instance_type" {
  type    = string
  default = "t3.small"
}

variable "ssh_cidr" {
  type        = string
  description = "CIDR allowed to SSH, e.g. your IP /32"
}

variable "public_key_path" {
  type    = string
  default = "~/.ssh/id_ed25519.pub"
}

data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}

resource "aws_key_pair" "deploy" {
  key_name_prefix = "lomi-review-"
  public_key      = file(pathexpand(var.public_key_path))
}

resource "aws_security_group" "app" {
  name_prefix = "lomi-review-"
  description = "Lomi review app: HTTP public, SSH restricted"

  ingress {
    description = "HTTP (Caddy: ACME challenge and redirect to HTTPS)"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    description = "HTTPS (Caddy: API for the Vercel web app)"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    description = "SSH"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = [var.ssh_cidr]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_instance" "app" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  key_name               = aws_key_pair.deploy.key_name
  vpc_security_group_ids = [aws_security_group.app.id]

  root_block_device {
    volume_size = 30
    volume_type = "gp3"
  }

  user_data = <<-EOT
    #!/bin/bash
    set -eux
    curl -fsSL https://get.docker.com | sh
    usermod -aG docker ubuntu
    # 2 GB swap: the image build (pnpm install + turbo build) is tight on 2 GB RAM.
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  EOT

  tags = { Name = "lomi-review" }
}

resource "aws_eip" "app" {
  instance = aws_instance.app.id
  domain   = "vpc"
}

output "public_ip" {
  value = aws_eip.app.public_ip
}

# HTTPS hostname for the API without owning a domain: sslip.io resolves
# a-b-c-d.sslip.io to a.b.c.d, and Caddy gets a Let's Encrypt certificate for it.
output "api_domain" {
  value = "${replace(aws_eip.app.public_ip, ".", "-")}.sslip.io"
}

output "api_url" {
  value = "https://${replace(aws_eip.app.public_ip, ".", "-")}.sslip.io"
}
